import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import type { Stats } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { LocalVisionArtifact, LocalVisionDownloadPhase, LocalVisionDownloadProgress } from "@sentra/contracts";
import {
  artifactExecutablePath,
  artifactExtractionPath,
  artifactInstallPath,
  artifactPartialPath,
  isArtifactInstalled,
  resolveArtifactPlatform,
} from "./cache";

/**
 * Downloads one pinned artifact over HTTPS into the cache: resume when the server honours a Range
 * request, SHA-256 before the bytes are accepted, then an atomic move into place (a zip is extracted
 * for the server build first). Every expected failure is a typed result; nothing here throws.
 *
 * URLs come from the parsed manifest, where `@sentra/contracts` already enforces HTTPS. `deps` exists
 * for tests (loopback HTTP server, fake platform, a missing extraction tool), not for production use.
 */

const EXTRACTION_TIMEOUT_MS = 5 * 60_000;
const XATTR_TIMEOUT_MS = 10_000;
const MIN_PROGRESS_STEP_BYTES = 256 * 1024;

export type DownloadFailureCode =
  | "unsupported_platform"
  | "network"
  | "http"
  | "incomplete"
  | "checksum"
  | "archive"
  | "missing_tool"
  | "io";

export interface ArtifactInstalled {
  kind: "installed";
  artifact: LocalVisionArtifact;
  /** File, or extracted server directory, inside the cache. */
  path: string;
  /** llama-server executable for a server artifact; null otherwise. */
  executablePath: string | null;
  /** Bytes written by this call; zero when the artifact was already installed. */
  receivedBytes: number;
  /** Bytes already on disk from an earlier interrupted attempt. */
  resumedFromBytes: number;
  /** macOS only: set when Gatekeeper would block the fresh binary. Never stripped silently. */
  quarantineNotice: string | null;
}

export interface ArtifactFailed {
  kind: "failed";
  artifact: LocalVisionArtifact;
  code: DownloadFailureCode;
  reason: string;
  hint: string | null;
}

export type ArtifactInstallResult = ArtifactInstalled | ArtifactFailed;

export interface DownloadDependencies {
  fetch?: typeof fetch;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Overrides the platform extraction tool; used by tests for the missing-tool path. */
  extractionCommand?: string;
}

export interface DownloadArtifactParams {
  artifact: LocalVisionArtifact;
  rootDir: string;
  onProgress?: (progress: LocalVisionDownloadProgress) => void;
  log?: (line: string) => void;
  deps?: DownloadDependencies;
}

interface ReportParams {
  phase: LocalVisionDownloadPhase;
  force?: boolean;
}

interface FailureParams {
  code: DownloadFailureCode;
  reason: string;
  hint?: string | null;
}

interface ExtractionTool {
  command: string;
  args: string[];
}

interface ToolOutcome {
  ok: boolean;
  spawnFailed: boolean;
  stdout: string;
  stderr: string;
}

interface ToolParams {
  command: string;
  args: string[];
  timeoutMs: number;
}

function errorMessage({ error }: { error: unknown }): string {
  return error instanceof Error ? error.message : String(error);
}

async function statOrNull({ path }: { path: string }): Promise<Stats | null> {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

function sha256OfFile({ path }: { path: string }): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("error", reject);
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.on("end", () => {
      resolve(hash.digest("hex"));
    });
  });
}

function contentRangeStart({ header }: { header: string | null }): number | null {
  if (header === null) {
    return null;
  }
  const match = /^bytes (\d+)-\d+\/(?:\d+|\*)$/.exec(header.trim());
  return match === null ? null : Number(match[1]);
}

function formatBytes({ bytes }: { bytes: number }): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${bytes} B`;
}

function artifactLabel({ artifact }: { artifact: LocalVisionArtifact }): string {
  return artifact.kind === "server" ? `llama-server (${artifact.platform})` : `${artifact.kind} (${artifact.platform})`;
}

/** `ditto`/`unzip` on macOS, `unzip` on Linux, `tar` (bsdtar reads zips) on Windows. */
function extractionTool({ platform, archivePath, destination, override }: { platform: NodeJS.Platform; archivePath: string; destination: string; override?: string }): ExtractionTool | null {
  const command = override ?? (platform === "darwin" ? "ditto" : platform === "win32" ? "tar" : platform === "linux" ? "unzip" : null);
  if (command === null) {
    return null;
  }
  if (override !== undefined) {
    return { command, args: [archivePath, destination] };
  }
  if (platform === "darwin") {
    return { command, args: ["-x", "-k", archivePath, destination] };
  }
  if (platform === "win32") {
    return { command, args: ["-xf", archivePath, "-C", destination] };
  }
  return { command, args: ["-q", "-o", archivePath, "-d", destination] };
}

function extractionHint({ platform }: { platform: NodeJS.Platform }): string {
  if (platform === "darwin") {
    return "macOS ships ditto; if it is missing, restore it with: xcode-select --install";
  }
  if (platform === "win32") {
    return "Windows 10 and later ship tar.exe; run: where tar";
  }
  return "install unzip with your package manager (for example: apt install unzip)";
}

function runTool({ command, args, timeoutMs }: ToolParams): Promise<ToolOutcome> {
  return new Promise<ToolOutcome>((resolve) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ ok: true, spawnFailed: false, stdout: typeof stdout === "string" ? stdout : "", stderr: "" });
        return;
      }
      const spawnFailed = (error as NodeJS.ErrnoException).code === "ENOENT";
      resolve({
        ok: false,
        spawnFailed,
        stdout: typeof stdout === "string" ? stdout : "",
        stderr: typeof stderr === "string" ? stderr.trim().slice(0, 300) : "",
      });
    });
  });
}

/** Reports the macOS quarantine attribute when present. The file is left untouched. */
async function quarantineNotice({ path, platform }: { path: string; platform: NodeJS.Platform }): Promise<string | null> {
  if (platform !== "darwin") {
    return null;
  }
  const outcome = await runTool({ command: "xattr", args: ["-p", "com.apple.quarantine", path], timeoutMs: XATTR_TIMEOUT_MS });
  if (!outcome.ok || outcome.stdout.trim().length === 0) {
    return null;
  }
  return `macOS quarantined the vision binary; approve it in System Settings > Privacy & Security, or run: xattr -d com.apple.quarantine "${path}"`;
}

export async function downloadArtifact(params: DownloadArtifactParams): Promise<ArtifactInstallResult> {
  try {
    return await runDownload(params);
  } catch (error) {
    params.log?.(`vision download failed: ${errorMessage({ error })}`);
    return {
      kind: "failed",
      artifact: params.artifact,
      code: "io",
      reason: `could not install the vision model: ${errorMessage({ error })}`,
      hint: "check that the cache directory is writable and has free space",
    };
  }
}

async function runDownload({ artifact, rootDir, onProgress, log = () => {}, deps = {} }: DownloadArtifactParams): Promise<ArtifactInstallResult> {
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const hostPlatform = resolveArtifactPlatform({ platform, arch });
  const neededPlatform = artifact.platform === "any" ? hostPlatform : artifact.platform;

  if (hostPlatform === null || neededPlatform !== hostPlatform) {
    return {
      kind: "failed",
      artifact,
      code: "unsupported_platform",
      reason: `the vision model has no ${platform}-${arch} build`,
      hint: "healing stays unavailable on this machine",
    };
  }

  const label = artifactLabel({ artifact });
  const totalBytes = artifact.sizeBytes;
  const progressStep = Math.max(MIN_PROGRESS_STEP_BYTES, Math.floor(totalBytes / 100));
  let received = 0;
  let lastReported = 0;

  const report = ({ phase, force = false }: ReportParams): void => {
    if (onProgress === undefined) {
      return;
    }
    if (!force && phase === "downloading" && received - lastReported < progressStep) {
      return;
    }
    lastReported = received;
    onProgress({ artifact, receivedBytes: received, totalBytes, phase });
  };

  const fail = ({ code, reason, hint = null }: FailureParams): ArtifactFailed => {
    report({ phase: "failed", force: true });
    log(`${label}: ${reason}`);
    return { kind: "failed", artifact, code, reason, hint };
  };

  if (await isArtifactInstalled({ rootDir, artifact })) {
    received = totalBytes;
    report({ phase: "ready", force: true });
    log(`${label} already installed`);
    return {
      kind: "installed",
      artifact,
      path: artifactInstallPath({ rootDir, artifact }),
      executablePath: artifactExecutablePath({ rootDir, artifact }),
      receivedBytes: 0,
      resumedFromBytes: 0,
      quarantineNotice: null,
    };
  }

  const partialPath = artifactPartialPath({ rootDir, artifact });
  await mkdir(dirname(partialPath), { recursive: true });

  const installServer = async ({ resumedFrom }: { resumedFrom: number }): Promise<ArtifactInstallResult> => {
    if (artifact.archivePath === null) {
      return fail({ code: "archive", reason: `${label} has no archivePath in the manifest`, hint: null });
    }
    report({ phase: "extracting", force: true });
    const extractionDir = artifactExtractionPath({ rootDir, artifact });
    await rm(extractionDir, { recursive: true, force: true });
    await mkdir(extractionDir, { recursive: true });

    const tool = extractionTool({ platform, archivePath: partialPath, destination: extractionDir, override: deps.extractionCommand });
    if (tool === null) {
      return fail({ code: "unsupported_platform", reason: `no zip extractor is known for ${platform}`, hint: null });
    }
    const outcome = await runTool({ command: tool.command, args: tool.args, timeoutMs: EXTRACTION_TIMEOUT_MS });
    if (!outcome.ok) {
      await rm(extractionDir, { recursive: true, force: true });
      if (outcome.spawnFailed) {
        return fail({ code: "missing_tool", reason: `${tool.command} is not available to extract the vision model`, hint: extractionHint({ platform }) });
      }
      return fail({
        code: "archive",
        reason: `extracting ${label} failed${outcome.stderr.length > 0 ? `: ${outcome.stderr}` : ""}`,
        hint: "the downloaded archive is kept; run again to retry extraction",
      });
    }

    const executableInExtraction = join(extractionDir, ...artifact.archivePath.split("/").filter((part) => part.length > 0));
    const relativePart = relative(extractionDir, executableInExtraction);
    if (relativePart.startsWith("..") || isAbsolute(relativePart)) {
      await rm(extractionDir, { recursive: true, force: true });
      return fail({ code: "archive", reason: `${label} archivePath escapes the extraction directory`, hint: null });
    }
    const extracted = await statOrNull({ path: executableInExtraction });
    if (extracted === null || !extracted.isFile()) {
      await rm(extractionDir, { recursive: true, force: true });
      return fail({ code: "archive", reason: `the archive does not contain ${artifact.archivePath}`, hint: null });
    }
    if (platform !== "win32") {
      await chmod(executableInExtraction, 0o755);
    }

    const targetPath = artifactInstallPath({ rootDir, artifact });
    await rm(targetPath, { recursive: true, force: true });
    await rename(extractionDir, targetPath);
    await rm(partialPath, { force: true });

    const executablePath = artifactExecutablePath({ rootDir, artifact });
    const notice = executablePath === null ? null : await quarantineNotice({ path: executablePath, platform });
    if (notice !== null) {
      log(notice);
    }
    received = totalBytes;
    report({ phase: "ready", force: true });
    log(`${label} installed`);
    return {
      kind: "installed",
      artifact,
      path: targetPath,
      executablePath,
      receivedBytes: totalBytes - resumedFrom,
      resumedFromBytes: resumedFrom,
      quarantineNotice: notice,
    };
  };

  const installVerified = async ({ resumedFrom, alreadyHashed = false }: { resumedFrom: number; alreadyHashed?: boolean }): Promise<ArtifactInstallResult> => {
    report({ phase: "verifying", force: true });
    if (!alreadyHashed) {
      const digest = await sha256OfFile({ path: partialPath });
      if (digest !== artifact.sha256) {
        await rm(partialPath, { force: true });
        return fail({
          code: "checksum",
          reason: `checksum mismatch for ${label}`,
          hint: "the file did not match the pinned SHA-256 and was deleted",
        });
      }
    }
    if (artifact.kind === "server") {
      return installServer({ resumedFrom });
    }
    const targetPath = artifactInstallPath({ rootDir, artifact });
    await mkdir(dirname(targetPath), { recursive: true });
    await rm(targetPath, { force: true });
    await rename(partialPath, targetPath);
    received = totalBytes;
    report({ phase: "ready", force: true });
    log(`${label} installed`);
    return {
      kind: "installed",
      artifact,
      path: targetPath,
      executablePath: null,
      receivedBytes: totalBytes - resumedFrom,
      resumedFromBytes: resumedFrom,
      quarantineNotice: null,
    };
  };

  /** A previous attempt already wrote every byte; verify and install without the network. */
  const existing = await statOrNull({ path: partialPath });
  if (existing !== null && existing.size === totalBytes) {
    const digest = await sha256OfFile({ path: partialPath });
    if (digest === artifact.sha256) {
      return installVerified({ resumedFrom: totalBytes, alreadyHashed: true });
    }
    await rm(partialPath, { force: true });
  } else if (existing !== null && existing.size > totalBytes) {
    await rm(partialPath, { force: true });
  }

  const resumeFrom = existing !== null && existing.size < totalBytes ? existing.size : 0;
  const fetchImpl = deps.fetch ?? fetch;

  const request = ({ from }: { from: number }): Promise<Response> =>
    fetchImpl(artifact.url, {
      redirect: "follow",
      headers: from > 0 ? { range: `bytes=${from}-` } : {},
    });

  let from = resumeFrom;
  let response: Response;
  try {
    response = await request({ from });
  } catch (error) {
    return fail({
      code: "network",
      reason: `could not download ${label}: ${errorMessage({ error })}`,
      hint: "check the connection and run again; the download resumes",
    });
  }

  if (response.status === 416 && from > 0) {
    await rm(partialPath, { force: true });
    from = 0;
    try {
      response = await request({ from: 0 });
    } catch (error) {
      return fail({
        code: "network",
        reason: `could not download ${label}: ${errorMessage({ error })}`,
        hint: "check the connection and run again",
      });
    }
  }

  if (!response.ok) {
    return fail({ code: "http", reason: `HTTP ${response.status} fetching ${label}`, hint: null });
  }

  if (from > 0) {
    const rangeStart = response.status === 206 ? contentRangeStart({ header: response.headers.get("content-range") }) : null;
    if (rangeStart !== from) {
      // The server ignored the range (200) or answered a different one: start over instead of appending.
      from = 0;
    }
  }

  const body = response.body;
  if (body === null) {
    return fail({ code: "network", reason: `the server sent no body for ${label}`, hint: null });
  }

  received = from;
  lastReported = from;
  report({ phase: "downloading", force: true });
  log(from > 0 ? `resuming ${label} at ${formatBytes({ bytes: from })} of ${formatBytes({ bytes: totalBytes })}` : `downloading ${label} (${formatBytes({ bytes: totalBytes })})`);

  // Create the file before the body arrives so an interrupted attempt is resumable and visible as partial.
  await writeFile(partialPath, Buffer.alloc(0), { flag: from > 0 ? "a" : "w" });

  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      const bytes = typeof chunk === "string" ? Buffer.byteLength(chunk) : (chunk as Buffer).length;
      received += bytes;
      report({ phase: "downloading" });
      callback(null, chunk);
    },
  });

  try {
    // lib.dom's ReadableStream and @types/node's differ at the type level only; fetch's body is the same stream.
    await pipeline(Readable.fromWeb(body as unknown as Parameters<typeof Readable.fromWeb>[0]), counter, createWriteStream(partialPath, { flags: from > 0 ? "a" : "w" }));
  } catch (error) {
    return fail({
      code: "network",
      reason: `download of ${label} was interrupted: ${errorMessage({ error })}`,
      hint: "run again to resume from the bytes already kept",
    });
  }

  const finalSize = (await statOrNull({ path: partialPath }))?.size ?? 0;
  if (finalSize < totalBytes) {
    return fail({ code: "incomplete", reason: `received ${finalSize} of ${totalBytes} bytes for ${label}`, hint: "run again to resume" });
  }
  if (finalSize > totalBytes) {
    await rm(partialPath, { force: true });
    return fail({ code: "incomplete", reason: `received more bytes than pinned for ${label}`, hint: "the download was discarded" });
  }

  return installVerified({ resumedFrom: from });
}
