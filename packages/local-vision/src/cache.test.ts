import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import type { LocalVisionArtifact } from "@sentra/contracts";
import {
  artifactExecutablePath,
  artifactInstallPath,
  artifactPartialPath,
  isArtifactInstalled,
  readCacheStatus,
  removeCache,
  resolveArtifactPlatform,
  resolveCacheDirectory,
  selectArtifacts,
} from "./cache";
import type { CacheDirectory } from "./cache";

const HOME = "/Users/test";
const directories: string[] = [];

interface ArtifactOverrides {
  kind?: LocalVisionArtifact["kind"];
  platform?: LocalVisionArtifact["platform"];
  fileName?: string;
  sizeBytes?: number;
  sha256?: string;
  archivePath?: string | null;
}

function createArtifact({ kind = "model", platform = "any", fileName = "model.gguf", sizeBytes = 4, sha256 = "a".repeat(64), archivePath }: ArtifactOverrides = {}): LocalVisionArtifact {
  return {
    kind,
    platform,
    url: `https://example.invalid/vision/${fileName}`,
    sizeBytes,
    sha256,
    archivePath: archivePath === undefined ? (kind === "server" ? "llama-server" : null) : archivePath,
  };
}

async function createCacheRoot(): Promise<CacheDirectory> {
  const rootDir = await mkdtemp(join(tmpdir(), "sentra-lv-cache-"));
  directories.push(rootDir);
  return { rootDir, source: "platform" };
}

async function writeInstalled({ rootDir, artifact, bytes }: { rootDir: string; artifact: LocalVisionArtifact; bytes: Buffer }): Promise<void> {
  const path = artifactInstallPath({ rootDir, artifact });
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true });
    }),
  );
});

describe("resolveCacheDirectory", () => {
  it("uses ~/Library/Caches on macOS", () => {
    const directory = resolveCacheDirectory({ environment: { platform: "darwin", env: {}, homeDir: HOME } });
    assert.equal(directory.rootDir, join(HOME, "Library", "Caches", "sentra-qa", "models"));
    assert.equal(directory.source, "platform");
  });

  it("uses XDG_CACHE_HOME on Linux", () => {
    const directory = resolveCacheDirectory({
      environment: { platform: "linux", env: { XDG_CACHE_HOME: "/var/cache/test" }, homeDir: "/home/test" },
    });
    assert.equal(directory.rootDir, "/var/cache/test/sentra-qa/models");
  });

  it("falls back to ~/.cache on Linux", () => {
    const directory = resolveCacheDirectory({ environment: { platform: "linux", env: {}, homeDir: "/home/test" } });
    assert.equal(directory.rootDir, "/home/test/.cache/sentra-qa/models");
  });

  it("uses LOCALAPPDATA on Windows", () => {
    const directory = resolveCacheDirectory({
      environment: { platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local" }, homeDir: "C:\\Users\\test" },
    });
    assert.equal(directory.rootDir, "C:\\Users\\test\\AppData\\Local\\sentra-qa\\Cache\\models");
  });

  it("falls back to AppData\\Local on Windows", () => {
    const directory = resolveCacheDirectory({ environment: { platform: "win32", env: {}, homeDir: "C:\\Users\\test" } });
    assert.equal(directory.rootDir, "C:\\Users\\test\\AppData\\Local\\sentra-qa\\Cache\\models");
  });

  it("honours SENTRA_MODEL_DIR on every platform", () => {
    const darwin = resolveCacheDirectory({ environment: { platform: "darwin", env: { SENTRA_MODEL_DIR: "/custom/models" }, homeDir: HOME } });
    assert.equal(darwin.rootDir, "/custom/models");
    assert.equal(darwin.source, "environment");

    const linux = resolveCacheDirectory({ environment: { platform: "linux", env: { SENTRA_MODEL_DIR: "/custom/models" }, homeDir: "/home/test" } });
    assert.equal(linux.rootDir, "/custom/models");

    const windows = resolveCacheDirectory({
      environment: { platform: "win32", env: { SENTRA_MODEL_DIR: "D:\\models" }, homeDir: "C:\\Users\\test" },
    });
    assert.equal(windows.rootDir, "D:\\models");
  });

  it("ignores a blank SENTRA_MODEL_DIR", () => {
    const directory = resolveCacheDirectory({ environment: { platform: "darwin", env: { SENTRA_MODEL_DIR: "   " }, homeDir: HOME } });
    assert.equal(directory.source, "platform");
  });
});

describe("resolveArtifactPlatform", () => {
  it("maps the four supported platforms", () => {
    assert.equal(resolveArtifactPlatform({ platform: "darwin", arch: "arm64" }), "darwin-arm64");
    assert.equal(resolveArtifactPlatform({ platform: "darwin", arch: "x64" }), "darwin-x64");
    assert.equal(resolveArtifactPlatform({ platform: "linux", arch: "x64" }), "linux-x64");
    assert.equal(resolveArtifactPlatform({ platform: "win32", arch: "x64" }), "win32-x64");
  });

  it("returns null for anything else", () => {
    assert.equal(resolveArtifactPlatform({ platform: "linux", arch: "arm64" }), null);
    assert.equal(resolveArtifactPlatform({ platform: "freebsd", arch: "x64" }), null);
  });
});

describe("selectArtifacts", () => {
  it("picks one server build plus the platform-independent files", () => {
    const serverArm = createArtifact({ kind: "server", platform: "darwin-arm64", fileName: "server-arm.zip" });
    const serverLinux = createArtifact({ kind: "server", platform: "linux-x64", fileName: "server-linux.zip" });
    const model = createArtifact({ fileName: "model.gguf" });

    const selected = selectArtifacts({ artifacts: [serverArm, serverLinux, model], platform: "darwin-arm64" });

    assert.deepEqual(
      selected.map((artifact) => artifact.url),
      [serverArm.url, model.url],
    );
  });
});

describe("readCacheStatus", () => {
  it("reports missing when nothing was installed", async () => {
    const directory = await createCacheRoot();
    const artifacts = [createArtifact({ fileName: "model.gguf", sizeBytes: 4 })];

    const status = await readCacheStatus({ directory, artifacts });

    assert.equal(status.state, "missing");
    assert.equal(status.bytesUsed, 0);
    assert.equal(status.artifacts[0]?.state, "missing");
  });

  it("reports installed when every file has its pinned size and the server executable exists", async () => {
    const directory = await createCacheRoot();
    const model = createArtifact({ fileName: "model.gguf", sizeBytes: 4 });
    const projector = createArtifact({ kind: "projector", fileName: "mmproj.gguf", sizeBytes: 3 });
    const server = createArtifact({ kind: "server", platform: "darwin-arm64", fileName: "server.zip" });

    await writeInstalled({ rootDir: directory.rootDir, artifact: model, bytes: Buffer.alloc(4) });
    await writeInstalled({ rootDir: directory.rootDir, artifact: projector, bytes: Buffer.alloc(3) });
    const executablePath = artifactExecutablePath({ rootDir: directory.rootDir, artifact: server });
    assert.ok(executablePath !== null);
    await mkdir(dirname(executablePath), { recursive: true });
    await writeFile(executablePath, "#!/bin/sh\n");

    const status = await readCacheStatus({ directory, artifacts: [model, projector, server] });

    assert.equal(status.state, "installed");
    assert.deepEqual(
      status.artifacts.map((entry) => entry.state),
      ["installed", "installed", "installed"],
    );
    assert.ok(status.bytesUsed > 0);
  });

  it("reports partial for a short file and for a kept partial download", async () => {
    const directory = await createCacheRoot();
    const shortModel = createArtifact({ fileName: "short.gguf", sizeBytes: 4 });
    const interrupted = createArtifact({ kind: "projector", fileName: "resume.gguf", sizeBytes: 16 });
    await writeInstalled({ rootDir: directory.rootDir, artifact: shortModel, bytes: Buffer.alloc(2) });
    const partialPath = artifactPartialPath({ rootDir: directory.rootDir, artifact: interrupted });
    await mkdir(dirname(partialPath), { recursive: true });
    await writeFile(partialPath, Buffer.alloc(5));

    const status = await readCacheStatus({ directory, artifacts: [shortModel, interrupted] });

    assert.equal(status.state, "partial");
    assert.deepEqual(
      status.artifacts.map((entry) => entry.state),
      ["partial", "partial"],
    );
    assert.equal(status.bytesUsed, 7);
  });

  it("never counts a partial download as installed", async () => {
    const directory = await createCacheRoot();
    const artifact = createArtifact({ fileName: "model.gguf", sizeBytes: 16 });
    const partialPath = artifactPartialPath({ rootDir: directory.rootDir, artifact });
    await mkdir(dirname(partialPath), { recursive: true });
    await writeFile(partialPath, Buffer.alloc(16));

    assert.equal(await isArtifactInstalled({ rootDir: directory.rootDir, artifact }), false);
    const status = await readCacheStatus({ directory, artifacts: [artifact] });
    assert.equal(status.artifacts[0]?.state, "partial");
  });
});

describe("removeCache", () => {
  it("removes the cache and treats a missing directory as success", async () => {
    const directory = await createCacheRoot();
    const artifact = createArtifact({ fileName: "model.gguf", sizeBytes: 4 });
    await writeInstalled({ rootDir: directory.rootDir, artifact, bytes: Buffer.alloc(4) });

    const first = await removeCache({ directory });
    assert.equal(first.kind, "removed");
    assert.ok(first.kind === "removed" && first.bytesFreed >= 4);
    assert.equal(existsSync(directory.rootDir), false);

    const second = await removeCache({ directory });
    assert.equal(second.kind, "missing");
  });
});
