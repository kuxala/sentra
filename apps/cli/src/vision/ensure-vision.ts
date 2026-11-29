import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ArtifactInstallResult,
  CacheEnvironment,
  CacheStatus,
  DownloadArtifactParams,
  LocalVisionArtifact,
  LocalVisionArtifactKind,
  LocalVisionManifest,
  LocalVisionServerOptions,
  ReadCacheStatusParams,
} from "@sentra/local-vision";
import {
  LOCAL_VISION_MANIFEST,
  downloadArtifact,
  readCacheStatus,
  resolveArtifactPlatform,
  resolveCacheDirectory,
  selectArtifacts,
  startLocalVisionServer,
} from "@sentra/local-vision";
import { StepLogEntrySchema } from "@sentra/contracts";
import type { CliConfig, HandTestFile, VisionUnavailableReason } from "@sentra/contracts";

/**
 * Decision 7: when a run needs the local vision model.
 *
 * - no `clickOn` step and no cached model: nothing is downloaded, no process starts, the run is
 *   unchanged and the runner records healing `unavailable`;
 * - any `clickOn` step: the model is ensured before the tests start, then the server starts;
 * - a cached model: the server starts at run start so healing is available;
 * - `--no-ai` or `ai.localModel: off`: no download, no server, reason `off`;
 * - unsupported machine, a missing model or a server that will not start are reasons, never throws.
 *
 * The server is returned with its `stop`, which the caller wires to the end of the run. P3 already
 * registers the Ctrl-C and exit hooks, so a crash cannot leak the process either.
 */

const STEPS_FILE = "steps.jsonl";
const MODEL_INSTALL_COMMAND = "npx sentra-qa model install";
const NON_TTY_STEP_PERCENT = 10;
const PERCENT_FULL = 100;
const BYTES_PER_KILOBYTE = 1024;
const BYTES_PER_MEGABYTE = 1024 * 1024;
const BYTES_PER_GIGABYTE = 1024 * 1024 * 1024;
const OFF_MESSAGE = "off (--no-ai or ai.localModel)";
const NOT_INSTALLED_MESSAGE = "not installed; plain-English click steps cannot run";

/** A started server, narrowed to what the CLI needs: its address and how to stop it. */
export interface VisionServerHandle {
  url: string;
  stop: () => Promise<void>;
}

export type VisionServerResult =
  | { kind: "ready"; server: VisionServerHandle }
  | { kind: "unavailable"; reason: string };

export interface VisionDeps {
  /** Pinned manifest; tests pass a small one with real byte sizes. */
  manifest?: LocalVisionManifest;
  environment?: Partial<CacheEnvironment>;
  platform?: NodeJS.Platform;
  arch?: string;
  /** P3 cache functions, injected so no test touches the real cache or the network. */
  readCache?: (params: ReadCacheStatusParams) => Promise<CacheStatus>;
  download?: (params: DownloadArtifactParams) => Promise<ArtifactInstallResult>;
  startServer?: (options: LocalVisionServerOptions) => Promise<VisionServerResult>;
  /** One line per download step; the server's own state lines go to its logger. */
  log?: (line: string) => void;
  /** Raw write with no newline added; the progress line redraws itself. */
  stdout?: (text: string) => void;
  /** True only when stdout is a terminal. */
  isTerminal?: boolean;
}

export interface EnsureVisionParams {
  /** The tests the runner is about to execute, AI-authored ones included. */
  tests: readonly HandTestFile[];
  /** `config.ai.localModel`. */
  localModel: CliConfig["ai"]["localModel"];
  /** `--no-ai`: wins over the config and equals `localModel: "off"`. */
  noAi?: boolean;
  deps?: VisionDeps;
}

interface VisionSetupBase {
  /** One line for the run summary, without the `Vision model:` prefix. */
  message: string;
  /** What a run without the model could do: the install command and its size, or why it cannot. */
  installHint: string;
  /** The line a local run prints; null when the run must look exactly as before. */
  notice: string | null;
}

export type VisionSetup =
  | (VisionSetupBase & { kind: "ready"; url: string; stop: () => Promise<void> })
  | (VisionSetupBase & { kind: "unavailable"; reason: VisionUnavailableReason });

interface ResolvedVisionDeps {
  manifest: LocalVisionManifest;
  environment: Partial<CacheEnvironment>;
  platform: NodeJS.Platform;
  arch: string;
  readCache: (params: ReadCacheStatusParams) => Promise<CacheStatus>;
  download: (params: DownloadArtifactParams) => Promise<ArtifactInstallResult>;
  startServer: (options: LocalVisionServerOptions) => Promise<VisionServerResult>;
  log: (line: string) => void;
  stdout: (text: string) => void;
  isTerminal: boolean;
}

interface UnavailableParams {
  reason: VisionUnavailableReason;
  message: string;
  installHint: string;
  announce: boolean;
}

interface InstalledPath {
  kind: LocalVisionArtifactKind;
  path: string;
  executablePath: string | null;
}

export interface InstalledPaths {
  binaryPath: string;
  modelPath: string;
  projectorPath: string;
}

interface InstallParams {
  artifacts: readonly LocalVisionArtifact[];
  rootDir: string;
  totalBytes: number;
  deps: ResolvedVisionDeps;
}

type InstallResult =
  | { kind: "installed"; paths: InstalledPaths }
  | { kind: "failed"; reason: VisionUnavailableReason; message: string };

interface ProgressParams {
  totalBytes: number;
  isTerminal: boolean;
  stdout: (text: string) => void;
}

export interface VisionProgress {
  report: (receivedBytes: number) => void;
  finish: () => void;
  stop: () => void;
}

interface FormatBytesParams {
  bytes: number;
}

interface CacheStatusParams {
  cache: CacheStatus;
}

interface PathsFromEntriesParams {
  entries: readonly InstalledPath[];
}

interface StartServerParams {
  paths: InstalledPaths;
  deps: ResolvedVisionDeps;
}

interface InstallHintParams {
  platform: string | null;
  totalBytes: number;
}

export interface TestsNeedVisionParams {
  tests: readonly HandTestFile[];
}

export interface HealingGap {
  /** Execution key the healing step belonged to. */
  scenarioKey: string;
  /** The testid, text or description the step asked for. */
  target: string;
}

interface ReadHealingGapsParams {
  /** Absolute run folder returned by `runHandTests`. */
  runFolder: string;
  /** One parsed `steps.jsonl` line per entry; injected so the reader is testable without a file. */
  readSteps?: (path: string) => readonly unknown[];
}

export interface HealingHintParams {
  count: number;
  installHint: string;
}

/** The hint a non-interactive run prints instead of asking to download and re-run. */
export function healingHintLine({ count, installHint }: HealingHintParams): string {
  const noun = count === 1 ? "check" : "checks";
  return `${count} ${noun} could have been healed: ${installHint}`;
}

/** Does any step of any loaded test ask for a plain-English click? */
export function testsNeedVision({ tests }: TestsNeedVisionParams): boolean {
  return tests.some((test) => test.steps.some((step) => "clickOn" in step));
}

/**
 * The decision table of Decision 7, in order: off, cache, whether the tests need the model, then the
 * server. Human-readable notices are returned for the caller to print; only download progress and
 * the server's own state lines are written here.
 */
export async function ensureVision({ tests, localModel, noAi = false, deps = {} }: EnsureVisionParams): Promise<VisionSetup> {
  const resolved = resolveDeps({ deps });
  const platform = resolveArtifactPlatform({ platform: resolved.platform, arch: resolved.arch });
  const artifacts = platform === null ? [] : selectArtifacts({ artifacts: resolved.manifest.artifacts, platform });
  const totalBytes = artifacts.reduce((total, artifact) => total + artifact.sizeBytes, 0);
  const installHint = installHintFor({ platform, totalBytes });

  try {
    if (noAi || localModel === "off") {
      return unavailable({ reason: "off", message: OFF_MESSAGE, installHint, announce: false });
    }

    const needed = testsNeedVision({ tests });
    if (platform === null || artifacts.length === 0) {
      return unavailable({
        reason: "unsupported-platform",
        message: `no build for ${resolved.platform}-${resolved.arch}`,
        installHint,
        announce: needed,
      });
    }

    const directory = resolveCacheDirectory({ environment: resolved.environment });
    const cache = await resolved.readCache({ directory, artifacts });
    let paths = cache.state === "installed" ? pathsFromCache({ cache }) : null;

    if (paths === null) {
      if (!needed) {
        return unavailable({ reason: "not-installed", message: NOT_INSTALLED_MESSAGE, installHint, announce: false });
      }
      const installed = await install({ artifacts, rootDir: directory.rootDir, totalBytes, deps: resolved });
      if (installed.kind === "failed") {
        return unavailable({ reason: installed.reason, message: installed.message, installHint, announce: true });
      }
      paths = installed.paths;
    }

    const started = await startServer({ paths, deps: resolved });
    if (started.kind === "unavailable") {
      return unavailable({
        reason: "server-failed",
        message: `the server did not start: ${started.reason}`,
        installHint,
        announce: true,
      });
    }

    const message = `ready on ${started.server.url}`;
    return {
      kind: "ready",
      url: started.server.url,
      stop: started.server.stop,
      message,
      installHint,
      notice: `Vision model: ${message}`,
    };
  } catch (error) {
    // A cache read, a download or a spawn that threw must never end a run.
    const detail = error instanceof Error ? error.message : String(error);
    return unavailable({
      reason: "server-failed",
      message: `the vision model could not start: ${detail}`,
      installHint,
      announce: true,
    });
  }
}

function resolveDeps({ deps }: { deps: VisionDeps }): ResolvedVisionDeps {
  return {
    manifest: deps.manifest ?? LOCAL_VISION_MANIFEST,
    environment: deps.environment ?? {},
    platform: deps.platform ?? process.platform,
    arch: deps.arch ?? process.arch,
    readCache: deps.readCache ?? readCacheStatus,
    download: deps.download ?? downloadArtifact,
    startServer: deps.startServer ?? startVisionServer,
    log: deps.log ?? ((line) => console.log(line)),
    stdout: deps.stdout ?? ((text) => process.stdout.write(text)),
    isTerminal: deps.isTerminal ?? process.stdout.isTTY === true,
  };
}

/** Keeps the CLI's handle independent of the server package's child process. */
async function startVisionServer(options: LocalVisionServerOptions): Promise<VisionServerResult> {
  const result = await startLocalVisionServer(options);
  if (result.kind === "unavailable") {
    return result;
  }
  return { kind: "ready", server: { url: result.server.url, stop: result.server.stop } };
}

function unavailable({ reason, message, installHint, announce }: UnavailableParams): VisionSetup {
  return {
    kind: "unavailable",
    reason,
    message,
    installHint,
    notice: announce ? `Vision model: ${message}` : null,
  };
}

function installHintFor({ platform, totalBytes }: InstallHintParams): string {
  if (platform === null) {
    return "the vision model is not available on this machine";
  }
  return `${MODEL_INSTALL_COMMAND} (${formatBytes({ bytes: totalBytes })})`;
}

function formatBytes({ bytes }: FormatBytesParams): string {
  if (bytes >= BYTES_PER_GIGABYTE) {
    return `${(bytes / BYTES_PER_GIGABYTE).toFixed(1)} GB`;
  }
  if (bytes >= BYTES_PER_MEGABYTE) {
    return `${(bytes / BYTES_PER_MEGABYTE).toFixed(1)} MB`;
  }
  if (bytes >= BYTES_PER_KILOBYTE) {
    return `${(bytes / BYTES_PER_KILOBYTE).toFixed(0)} KB`;
  }
  return `${bytes} B`;
}

function percentOf({ received, total }: { received: number; total: number }): number {
  if (total <= 0) {
    return PERCENT_FULL;
  }
  const percent = Math.floor((received / total) * PERCENT_FULL);
  return percent < 0 ? 0 : percent > PERCENT_FULL ? PERCENT_FULL : percent;
}

/**
 * Terminal: one line redrawn in place. Anything else: a percentage line at most every 10%, so a
 * CI log stays readable.
 */
function createProgress({ totalBytes, isTerminal, stdout }: ProgressParams): VisionProgress {
  let lastPercent = -1;
  let lastStep = 0;
  let done = false;

  const line = (received: number): string =>
    `Vision model: ${percentOf({ received, total: totalBytes })}% (${formatBytes({ bytes: received })} of ${formatBytes({ bytes: totalBytes })})`;

  const report = (receivedBytes: number): void => {
    if (done) {
      return;
    }
    const percent = percentOf({ received: receivedBytes, total: totalBytes });
    if (isTerminal) {
      if (percent === lastPercent) {
        return;
      }
      lastPercent = percent;
      stdout(`\r${line(receivedBytes)}`);
      return;
    }
    const step = Math.floor(percent / NON_TTY_STEP_PERCENT) * NON_TTY_STEP_PERCENT;
    if (step <= lastStep) {
      return;
    }
    lastStep = step;
    stdout(`Vision model: ${step}%\n`);
  };

  const finish = (): void => {
    if (done) {
      return;
    }
    done = true;
    if (isTerminal) {
      stdout(`\r${line(totalBytes)}\n`);
    }
  };

  const stop = (): void => {
    if (done) {
      return;
    }
    done = true;
    if (isTerminal) {
      stdout("\n");
    }
  };

  return { report, finish, stop };
}

/** Every artifact this machine needs, one download at a time; the first failure keeps its bytes. */
async function install({ artifacts, rootDir, totalBytes, deps }: InstallParams): Promise<InstallResult> {
  deps.log(`Downloading the vision model (${formatBytes({ bytes: totalBytes })}) into ${rootDir}`);
  const progress = createProgress({ totalBytes, isTerminal: deps.isTerminal, stdout: deps.stdout });
  const entries: InstalledPath[] = [];
  let completedBytes = 0;

  for (const artifact of artifacts) {
    const offset = completedBytes;
    const result = await deps.download({
      artifact,
      rootDir,
      onProgress: (event) => progress.report(offset + event.receivedBytes),
      log: deps.log,
    });
    if (result.kind === "failed") {
      progress.stop();
      return {
        kind: "failed",
        reason: result.code === "unsupported_platform" ? "unsupported-platform" : "not-installed",
        message: result.reason,
      };
    }
    completedBytes += artifact.sizeBytes;
    progress.report(completedBytes);
    if (result.quarantineNotice !== null) {
      deps.log(result.quarantineNotice);
    }
    entries.push({ kind: artifact.kind, path: result.path, executablePath: result.executablePath });
  }
  progress.finish();

  const paths = pathsFromEntries({ entries });
  if (paths === null) {
    return { kind: "failed", reason: "not-installed", message: NOT_INSTALLED_MESSAGE };
  }
  return { kind: "installed", paths };
}

function pathsFromCache({ cache }: CacheStatusParams): InstalledPaths | null {
  return pathsFromEntries({
    entries: cache.artifacts.map((entry) => ({
      kind: entry.artifact.kind,
      path: entry.path,
      executablePath: entry.executablePath,
    })),
  });
}

/** The server binary plus both weight files; null when any of the three is missing. */
function pathsFromEntries({ entries }: PathsFromEntriesParams): InstalledPaths | null {
  const server = entries.find((entry) => entry.kind === "server");
  const model = entries.find((entry) => entry.kind === "model");
  const projector = entries.find((entry) => entry.kind === "projector");
  if (server?.executablePath == null || model === undefined || projector === undefined) {
    return null;
  }
  return { binaryPath: server.executablePath, modelPath: model.path, projectorPath: projector.path };
}

async function startServer({ paths, deps }: StartServerParams): Promise<VisionServerResult> {
  return deps.startServer({
    binaryPath: paths.binaryPath,
    modelPath: paths.modelPath,
    projectorPath: paths.projectorPath,
  });
}

/** Every non-empty line of a `steps.jsonl`, unparsed: the contract decides what is valid. */
function readStepLogLines(path: string): readonly unknown[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as unknown);
}

/**
 * Steps whose healing outcome is `unavailable`, one entry per execution key and target. Best effort:
 * a missing or unreadable log means no hint, never a failed run.
 */
export function readHealingGaps({ runFolder, readSteps = readStepLogLines }: ReadHealingGapsParams): HealingGap[] {
  let entries: readonly unknown[];
  try {
    entries = readSteps(join(runFolder, STEPS_FILE));
  } catch {
    return [];
  }
  const gaps = new Map<string, HealingGap>();
  for (const entry of entries) {
    const parsed = StepLogEntrySchema.safeParse(entry);
    if (!parsed.success) {
      continue;
    }
    const healing = parsed.data.healing;
    if (healing === undefined || healing.outcome !== "unavailable") {
      continue;
    }
    const scenarioKey = parsed.data.scenarioKey ?? parsed.data.executionKey;
    if (scenarioKey === null) {
      continue;
    }
    gaps.set(`${scenarioKey}\u0000${healing.originalTarget}`, { scenarioKey, target: healing.originalTarget });
  }
  return [...gaps.values()];
}
