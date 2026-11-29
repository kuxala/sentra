import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { crc32, gzipSync } from "node:zlib";
import type { LocalVisionArtifact, LocalVisionDownloadPhase, LocalVisionPlatform } from "@sentra/contracts";
import { artifactInstallPath, artifactPartialPath, readCacheStatus, resolveArtifactPlatform } from "./cache";
import { downloadArtifact } from "./download";

const directories: string[] = [];
const servers: DownloadServer[] = [];

interface CapturedRequest {
  headers: IncomingHttpHeaders;
}

type ServerMode =
  | { kind: "full" }
  | { kind: "range" }
  | { kind: "ignore-range" }
  | { kind: "interrupt" }
  | { kind: "status"; status: number };

interface DownloadServer {
  url: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}

interface DownloadServerOptions {
  body: Buffer;
  mode: ServerMode;
}

interface FileArtifactParams {
  url: string;
  body: Buffer;
  kind?: "model" | "projector";
}

interface ServerArtifactParams {
  url: string;
  body: Buffer;
  platform: LocalVisionPlatform;
  archivePath: string;
}

interface ZipEntry {
  name: string;
  content: Buffer;
}

function sha256({ body }: { body: Buffer }): string {
  return createHash("sha256").update(body).digest("hex");
}

function parseRangeStart({ header }: { header: string | undefined }): number | null {
  const match = header === undefined ? null : /^bytes=(\d+)-$/.exec(header.trim());
  return match === null ? null : Number(match[1]);
}

async function listen({ server }: { server: ReturnType<typeof createServer> }): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  return address.port;
}

async function startDownloadServer({ body, mode }: DownloadServerOptions): Promise<DownloadServer> {
  const requests: CapturedRequest[] = [];
  const server = createServer((request, response: ServerResponse) => {
    requests.push({ headers: request.headers });
    request.resume();

    if (mode.kind === "status") {
      response.writeHead(mode.status);
      response.end();
      return;
    }

    if (mode.kind === "interrupt") {
      response.writeHead(200, { "content-length": String(body.length) });
      response.write(body.subarray(0, Math.floor(body.length / 2)));
      setTimeout(() => {
        response.destroy();
      }, 50);
      return;
    }

    const rangeStart = mode.kind === "range" ? parseRangeStart({ header: request.headers.range }) : null;
    if (rangeStart !== null) {
      if (rangeStart >= body.length) {
        response.writeHead(416, { "content-range": `bytes */${body.length}` });
        response.end();
        return;
      }
      response.writeHead(206, {
        "content-length": String(body.length - rangeStart),
        "content-range": `bytes ${rangeStart}-${body.length - 1}/${body.length}`,
      });
      response.end(body.subarray(rangeStart));
      return;
    }

    response.writeHead(200, { "content-length": String(body.length) });
    response.end(body);
  });
  const port = await listen({ server });
  const downloadServer: DownloadServer = {
    url: `http://127.0.0.1:${port}/vision/artifact`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
  servers.push(downloadServer);
  return downloadServer;
}

function fileArtifact({ url, body, kind = "model" }: FileArtifactParams): LocalVisionArtifact {
  return { kind, platform: "any", url, sizeBytes: body.length, sha256: sha256({ body }), archivePath: null };
}

function serverArtifact({ url, body, platform, archivePath }: ServerArtifactParams): LocalVisionArtifact {
  return { kind: "server", platform, url, sizeBytes: body.length, sha256: sha256({ body }), archivePath };
}

async function createCacheRoot(): Promise<string> {
  const rootDir = await mkdtemp(join(tmpdir(), "sentra-lv-download-"));
  directories.push(rootDir);
  return rootDir;
}

async function seedPartial({ rootDir, artifact, bytes }: { rootDir: string; artifact: LocalVisionArtifact; bytes: Buffer }): Promise<void> {
  const partialPath = artifactPartialPath({ rootDir, artifact });
  await mkdir(dirname(partialPath), { recursive: true });
  await writeFile(partialPath, bytes);
}

async function installedFile({ rootDir, artifact }: { rootDir: string; artifact: LocalVisionArtifact }): Promise<Buffer> {
  return readFile(artifactInstallPath({ rootDir, artifact }));
}

/** Minimal stored (uncompressed) zip, the shape of the win32-x64 llama-server release. */
function createStoredZip({ entries }: { entries: ZipEntry[] }): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const checksum = crc32(entry.content) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(entry.content.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, entry.content);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(entry.content.length, 20);
    central.writeUInt32LE(entry.content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + entry.content.length;
  }

  const centralSize = centralParts.reduce((total, part) => total + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, ...centralParts, end]);
}

function hostPlatform(): LocalVisionPlatform | null {
  return resolveArtifactPlatform({ platform: process.platform, arch: process.arch });
}

interface TarEntry {
  name: string;
  mode: number;
  content: Buffer;
}

const TAR_BLOCK_BYTES = 512;

function createTarHeader({ name, mode, size }: { name: string; mode: number; size: number }): Buffer {
  const header = Buffer.alloc(TAR_BLOCK_BYTES);
  header.write(name, 0, 100, "utf8");
  header.write(`${mode.toString(8).padStart(7, "0")}\0`, 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, "0")}\0`, 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0" + "00", 257, 8, "ascii");
  let checksum = 0;
  for (const byte of header) {
    checksum += byte;
  }
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

/** Minimal gzipped tar, the shape of the macOS/Linux llama-server releases. */
function createTarGz({ entries }: { entries: TarEntry[] }): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    parts.push(createTarHeader({ name: entry.name, mode: entry.mode, size: entry.content.length }), entry.content);
    const padding = (TAR_BLOCK_BYTES - (entry.content.length % TAR_BLOCK_BYTES)) % TAR_BLOCK_BYTES;
    if (padding > 0) {
      parts.push(Buffer.alloc(padding));
    }
  }
  parts.push(Buffer.alloc(TAR_BLOCK_BYTES * 2));
  return gzipSync(Buffer.concat(parts));
}

function serverExecutableName(): string {
  return process.platform === "win32" ? "llama-server.exe" : "llama-server";
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(async (server) => {
      await server.close();
    }),
  );
  await Promise.all(
    directories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true });
    }),
  );
});

describe("downloadArtifact", () => {
  it("downloads, verifies and installs a model file, then deletes the temp file", async () => {
    const body = Buffer.from("vision-model-bytes-for-the-test");
    const server = await startDownloadServer({ body, mode: { kind: "full" } });
    const rootDir = await createCacheRoot();
    const artifact = fileArtifact({ url: server.url, body });
    const phases: LocalVisionDownloadPhase[] = [];

    const result = await downloadArtifact({
      artifact,
      rootDir,
      onProgress: (progress) => phases.push(progress.phase),
    });

    assert.equal(result.kind, "installed");
    assert.equal(result.receivedBytes, body.length);
    assert.equal(result.resumedFromBytes, 0);
    assert.equal(result.executablePath, null);
    assert.deepEqual(await installedFile({ rootDir, artifact }), body);
    assert.equal(existsSync(artifactPartialPath({ rootDir, artifact })), false);
    assert.ok(phases.includes("downloading"));
    assert.ok(phases.includes("verifying"));
    assert.equal(phases.at(-1), "ready");
  });

  it("resumes a kept partial file with a Range request", async () => {
    const body = Buffer.alloc(4096);
    for (let index = 0; index < body.length; index += 1) {
      body[index] = index % 251;
    }
    const server = await startDownloadServer({ body, mode: { kind: "range" } });
    const rootDir = await createCacheRoot();
    const artifact = fileArtifact({ url: server.url, body });
    await seedPartial({ rootDir, artifact, bytes: body.subarray(0, 1500) });

    const result = await downloadArtifact({ artifact, rootDir });

    assert.equal(result.kind, "installed");
    assert.equal(result.resumedFromBytes, 1500);
    assert.equal(result.receivedBytes, body.length - 1500);
    assert.equal(server.requests[0]?.headers.range, "bytes=1500-");
    assert.deepEqual(await installedFile({ rootDir, artifact }), body);
  });

  it("restarts from zero when the server ignores the Range request", async () => {
    const body = Buffer.alloc(2048, 7);
    const server = await startDownloadServer({ body, mode: { kind: "ignore-range" } });
    const rootDir = await createCacheRoot();
    const artifact = fileArtifact({ url: server.url, body });
    await seedPartial({ rootDir, artifact, bytes: Buffer.alloc(600, 1) });

    const result = await downloadArtifact({ artifact, rootDir });

    assert.equal(result.kind, "installed");
    assert.equal(server.requests[0]?.headers.range, "bytes=600-");
    assert.equal(result.receivedBytes, body.length);
    assert.deepEqual(await installedFile({ rootDir, artifact }), body);
  });

  it("keeps the partial file and reports a typed failure when the connection drops", async () => {
    const body = Buffer.alloc(4096, 3);
    const server = await startDownloadServer({ body, mode: { kind: "interrupt" } });
    const rootDir = await createCacheRoot();
    const artifact = fileArtifact({ url: server.url, body });

    const result = await downloadArtifact({ artifact, rootDir });

    assert.equal(result.kind, "failed");
    assert.ok(result.kind === "failed" && result.code === "network");
    assert.equal(existsSync(artifactInstallPath({ rootDir, artifact })), false);
    const partial = await stat(artifactPartialPath({ rootDir, artifact }));
    assert.ok(partial.size > 0 && partial.size < body.length);
    assert.equal((await readCacheStatus({ directory: { rootDir, source: "platform" }, artifacts: [artifact] })).state, "partial");
  });

  it("rejects a checksum mismatch and deletes the temp file", async () => {
    const body = Buffer.from("the-bytes-the-server-sent");
    const server = await startDownloadServer({ body, mode: { kind: "full" } });
    const rootDir = await createCacheRoot();
    const artifact: LocalVisionArtifact = {
      kind: "model",
      platform: "any",
      url: server.url,
      sizeBytes: body.length,
      sha256: sha256({ body: Buffer.from("what-we-pinned") }),
      archivePath: null,
    };

    const result = await downloadArtifact({ artifact, rootDir });

    assert.equal(result.kind, "failed");
    assert.ok(result.kind === "failed" && result.code === "checksum");
    assert.equal(existsSync(artifactPartialPath({ rootDir, artifact })), false);
    assert.equal(existsSync(artifactInstallPath({ rootDir, artifact })), false);
  });

  it("returns a typed failure for an HTTP error", async () => {
    const server = await startDownloadServer({ body: Buffer.from("body"), mode: { kind: "status", status: 404 } });
    const rootDir = await createCacheRoot();
    const artifact = fileArtifact({ url: server.url, body: Buffer.from("body") });

    const result = await downloadArtifact({ artifact, rootDir });

    assert.equal(result.kind, "failed");
    assert.ok(result.kind === "failed" && result.code === "http");
    assert.equal(result.reason, "HTTP 404 fetching model (any)");
  });

  it("is idempotent and does not hit the network when the artifact is installed", async () => {
    const body = Buffer.from("cached-model");
    const server = await startDownloadServer({ body, mode: { kind: "full" } });
    const rootDir = await createCacheRoot();
    const artifact = fileArtifact({ url: server.url, body });

    const first = await downloadArtifact({ artifact, rootDir });
    const second = await downloadArtifact({ artifact, rootDir });

    assert.equal(first.kind, "installed");
    assert.equal(second.kind, "installed");
    assert.equal(second.kind === "installed" && second.receivedBytes, 0);
    assert.equal(server.requests.length, 1);
  });

  it("installs a complete partial file without downloading it again", async () => {
    const body = Buffer.from("finished-before-the-move");
    const server = await startDownloadServer({ body, mode: { kind: "full" } });
    const rootDir = await createCacheRoot();
    const artifact = fileArtifact({ url: server.url, body });
    await seedPartial({ rootDir, artifact, bytes: body });

    const result = await downloadArtifact({ artifact, rootDir });

    assert.equal(result.kind, "installed");
    assert.equal(server.requests.length, 0);
    assert.deepEqual(await installedFile({ rootDir, artifact }), body);
  });

  it("rejects an artifact pinned for another platform before any request", async () => {
    const body = Buffer.from("linux-server");
    const server = await startDownloadServer({ body, mode: { kind: "full" } });
    const rootDir = await createCacheRoot();
    const artifact = serverArtifact({ url: server.url, body, platform: "linux-x64", archivePath: "llama-server" });

    const result = await downloadArtifact({ artifact, rootDir, deps: { platform: "darwin", arch: "arm64" } });

    assert.equal(result.kind, "failed");
    assert.ok(result.kind === "failed" && result.code === "unsupported_platform");
    assert.equal(server.requests.length, 0);
  });

  it("extracts a tar.gz server archive into a nested directory, sets the executable bit and drops the archive", async (context) => {
    const platform = hostPlatform();
    if (platform === null) {
      context.skip(`no vision build for ${process.platform}-${process.arch}`);
      return;
    }
    const executable = Buffer.from("#!/bin/sh\nexit 0\n");
    const archivePath = `llama-b12843/${serverExecutableName()}`;
    const archive = createTarGz({
      entries: [
        { name: archivePath, mode: 0o755, content: executable },
        { name: "llama-b12843/libggml.dylib", mode: 0o644, content: Buffer.from("shared-library") },
      ],
    });
    const server = await startDownloadServer({ body: archive, mode: { kind: "full" } });
    const rootDir = await createCacheRoot();
    const artifact = serverArtifact({ url: server.url, body: archive, platform, archivePath });

    const result = await downloadArtifact({ artifact, rootDir });

    assert.equal(result.kind, "installed");
    assert.ok(result.kind === "installed" && result.executablePath !== null);
    if (result.kind !== "installed" || result.executablePath === null) {
      return;
    }
    assert.equal(result.executablePath, join(result.path, "llama-b12843", serverExecutableName()));
    assert.deepEqual(await readFile(result.executablePath), executable);
    assert.equal(existsSync(join(result.path, "llama-b12843", "libggml.dylib")), true);
    assert.equal(existsSync(artifactPartialPath({ rootDir, artifact })), false);
    if (process.platform !== "win32") {
      const mode = (await stat(result.executablePath)).mode;
      assert.notEqual(mode & 0o111, 0);
    }
  });

  it("extracts a win32-style flat zip with bsdtar", async (context) => {
    if (process.platform === "linux") {
      context.skip("GNU tar cannot read zip; the win32 zip is only extracted by bsdtar on macOS/Windows");
      return;
    }
    const platform = hostPlatform();
    if (platform === null) {
      context.skip(`no vision build for ${process.platform}-${process.arch}`);
      return;
    }
    const executable = Buffer.from("MZ fake llama-server.exe\n");
    const archive = createStoredZip({
      entries: [
        { name: "llama-server.exe", content: executable },
        { name: "ggml.dll", content: Buffer.from("windows-library") },
      ],
    });
    const server = await startDownloadServer({ body: archive, mode: { kind: "full" } });
    const rootDir = await createCacheRoot();
    const artifact = serverArtifact({ url: server.url, body: archive, platform, archivePath: "llama-server.exe" });

    const result = await downloadArtifact({ artifact, rootDir });

    assert.equal(result.kind, "installed");
    assert.ok(result.kind === "installed" && result.executablePath !== null);
    if (result.kind !== "installed" || result.executablePath === null) {
      return;
    }
    assert.deepEqual(await readFile(result.executablePath), executable);
    assert.equal(existsSync(join(result.path, "ggml.dll")), true);
    assert.equal(existsSync(artifactPartialPath({ rootDir, artifact })), false);
  });

  it("returns a typed archive failure for a corrupt server archive", async (context) => {
    const platform = hostPlatform();
    if (platform === null) {
      context.skip(`no vision build for ${process.platform}-${process.arch}`);
      return;
    }
    const archive = Buffer.from("this is not an archive");
    const server = await startDownloadServer({ body: archive, mode: { kind: "full" } });
    const rootDir = await createCacheRoot();
    const artifact = serverArtifact({ url: server.url, body: archive, platform, archivePath: serverExecutableName() });

    const result = await downloadArtifact({ artifact, rootDir });

    assert.equal(result.kind, "failed");
    assert.ok(result.kind === "failed" && result.code === "archive");
    assert.equal(existsSync(artifactInstallPath({ rootDir, artifact })), false);
  });

  it("returns a typed failure when the extraction tool is missing", async (context) => {
    const platform = hostPlatform();
    if (platform === null) {
      context.skip(`no vision build for ${process.platform}-${process.arch}`);
      return;
    }
    const archive = createTarGz({ entries: [{ name: serverExecutableName(), mode: 0o755, content: Buffer.from("#!/bin/sh\n") }] });
    const server = await startDownloadServer({ body: archive, mode: { kind: "full" } });
    const rootDir = await createCacheRoot();
    const artifact = serverArtifact({ url: server.url, body: archive, platform, archivePath: serverExecutableName() });

    const result = await downloadArtifact({
      artifact,
      rootDir,
      deps: { extractionCommand: "sentra-extraction-tool-that-does-not-exist" },
    });

    assert.equal(result.kind, "failed");
    assert.ok(result.kind === "failed" && result.code === "missing_tool");
    assert.ok(result.hint !== null);
    assert.equal(existsSync(artifactInstallPath({ rootDir, artifact })), false);
  });
});
