import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { artifactExecutablePath, artifactInstallPath } from "@sentra/local-vision";
import type { LocalVisionArtifact, LocalVisionManifest } from "@sentra/local-vision";
import type { LocalVisionDownloadProgress } from "@sentra/contracts";
import { readModelStatus, runModelCommand } from "./model";
import type { DownloadFunction, ModelCommandDeps } from "./model";

/**
 * `sentra model …` with the network, the clock and the terminal replaced: the fake download never
 * leaves the process, so every case is about the command's own output and exit code.
 */

const DARWIN_SERVER: LocalVisionArtifact = {
  kind: "server",
  platform: "darwin-arm64",
  url: "https://example.invalid/llama-server-darwin-arm64.zip",
  sizeBytes: 400,
  sha256: "a".repeat(64),
  archivePath: "llama-server",
};

const LINUX_SERVER: LocalVisionArtifact = {
  kind: "server",
  platform: "linux-x64",
  url: "https://example.invalid/llama-server-linux-x64.zip",
  sizeBytes: 300,
  sha256: "c".repeat(64),
  archivePath: "llama-server",
};

const MODEL_FILE: LocalVisionArtifact = {
  kind: "model",
  platform: "any",
  url: "https://example.invalid/ui-venus-q4_k_m.gguf",
  sizeBytes: 1000,
  sha256: "b".repeat(64),
  archivePath: null,
};

const PROJECTOR_FILE: LocalVisionArtifact = {
  kind: "projector",
  platform: "any",
  url: "https://example.invalid/ui-venus-mmproj-f16.gguf",
  sizeBytes: 600,
  sha256: "d".repeat(64),
  archivePath: null,
};

const MANIFEST: LocalVisionManifest = {
  modelLabel: "test model",
  llamaBuild: "test build",
  artifacts: [DARWIN_SERVER, LINUX_SERVER, MODEL_FILE, PROJECTOR_FILE],
};

/** 400 + 1000 + 600, so the up-front size is "2 KB". */
const DARWIN_TOTAL_BYTES = 2000;

interface CommandOutput {
  text: string;
  lines: string[];
  errors: string[];
}

interface HarnessParams {
  rootDir: string;
  download?: DownloadFunction;
  isTerminal?: boolean;
  platform?: NodeJS.Platform;
  arch?: string;
}

interface Harness {
  deps: ModelCommandDeps;
  output: CommandOutput;
  downloaded: LocalVisionArtifact[];
}

const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sentra-model-"));
  tempDirs.push(dir);
  return dir;
}

function installedResult({ artifact, rootDir }: { artifact: LocalVisionArtifact; rootDir: string }) {
  return {
    kind: "installed" as const,
    artifact,
    path: artifactInstallPath({ rootDir, artifact }),
    executablePath: artifactExecutablePath({ rootDir, artifact }),
    receivedBytes: artifact.sizeBytes,
    resumedFromBytes: 0,
    quarantineNotice: null,
  };
}

function harness({ rootDir, download, isTerminal = false, platform = "darwin", arch = "arm64" }: HarnessParams): Harness {
  const output: CommandOutput = { text: "", lines: [], errors: [] };
  const downloaded: LocalVisionArtifact[] = [];
  const fakeDownload: DownloadFunction = async (params) => {
    downloaded.push(params.artifact);
    if (download !== undefined) {
      return download(params);
    }
    return installedResult({ artifact: params.artifact, rootDir: params.rootDir });
  };
  const deps: ModelCommandDeps = {
    manifest: MANIFEST,
    environment: { platform, homeDir: rootDir, env: { SENTRA_MODEL_DIR: rootDir } },
    platform,
    arch,
    download: fakeDownload,
    isTerminal,
    stdout: (text) => {
      output.text += text;
    },
    stderr: (line) => {
      output.errors.push(line);
    },
  };
  return { deps, output, downloaded };
}

function linesOf({ output }: { output: CommandOutput }): string[] {
  return output.text.split("\n").filter((line) => line.trim().length > 0);
}

describe("model install", () => {
  it("prints the total size up front and downloads every artifact for this machine", async () => {
    const rootDir = tempDir();
    const { deps, output, downloaded } = harness({ rootDir });

    const code = await runModelCommand({ command: { kind: "install" }, deps });

    assert.equal(code, 0);
    assert.deepEqual(
      downloaded.map((artifact) => artifact.kind),
      ["server", "model", "projector"],
    );
    const first = linesOf({ output })[0] ?? "";
    assert.match(first, /Downloading the vision model \(2 KB\)/);
    assert.ok(first.includes(rootDir), `first line names the cache folder: ${first}`);
    assert.match(output.text, /Vision model ready in/);
  });

  it("downloads nothing when the cache is already complete", async () => {
    const rootDir = tempDir();
    installOnDisk({ rootDir });
    const { deps, output, downloaded } = harness({ rootDir });

    const code = await runModelCommand({ command: { kind: "install" }, deps });

    assert.equal(code, 0);
    assert.deepEqual(downloaded, []);
    assert.match(output.text, /already installed/);
  });

  it("prints one line and exits non-zero on an unsupported machine", async () => {
    const rootDir = tempDir();
    const { deps, output, downloaded } = harness({ rootDir, platform: "linux", arch: "arm64" });

    const code = await runModelCommand({ command: { kind: "install" }, deps });

    assert.notEqual(code, 0);
    assert.deepEqual(downloaded, []);
    assert.deepEqual(output.errors, ["the vision model has no build for this machine (linux-arm64)"]);
    assert.equal(output.text, "");
  });

  it("prints the reason and the hint of a failed download, with no stack trace", async () => {
    const rootDir = tempDir();
    const failure: DownloadFunction = async ({ artifact }) => ({
      kind: "failed",
      artifact,
      code: "network",
      reason: "could not download model (any): getaddrinfo ENOTFOUND example.invalid",
      hint: "check the connection and run again; the download resumes",
    });
    const { deps, output } = harness({ rootDir, download: failure });

    const code = await runModelCommand({ command: { kind: "install" }, deps });

    assert.equal(code, 2);
    assert.equal(output.errors.length, 2);
    assert.match(output.errors[0] ?? "", /could not download model/);
    assert.match(output.errors[1] ?? "", /^hint: /);
    const combined = `${output.text}${output.errors.join("\n")}`;
    assert.equal(combined.split("could not download model").length - 1, 1, "the failure is printed once");
    assert.doesNotMatch(output.errors.join("\n"), /\n\s+at /);
  });
});

describe("model status", () => {
  it("reports a missing model with the command that installs it", async () => {
    const rootDir = join(tempDir(), "absent");
    const { deps, output } = harness({ rootDir });

    const code = await runModelCommand({ command: { kind: "status" }, deps });

    assert.equal(code, 0);
    assert.match(output.text, /Vision model: not installed/);
    assert.match(output.text, /Machine: darwin-arm64/);
    assert.match(output.text, /Install: npx sentra-qa model install \(2 KB\)/);
  });

  it("reports an installed model with its size and path", async () => {
    const rootDir = tempDir();
    installOnDisk({ rootDir });
    const { deps, output } = harness({ rootDir });

    const code = await runModelCommand({ command: { kind: "status" }, deps });

    assert.equal(code, 0);
    assert.match(output.text, /Vision model: installed/);
    assert.ok(output.text.includes(rootDir), `status names the cache folder: ${output.text}`);
    assert.match(output.text, /\(2 KB\)/);
  });

  it("reports an interrupted download as partial", async () => {
    const rootDir = tempDir();
    installOnDisk({ rootDir });
    // A truncated model file is not an install: the size is part of the pin.
    writeFileSync(artifactInstallPath({ rootDir, artifact: MODEL_FILE }), Buffer.alloc(10));
    const { deps, output } = harness({ rootDir });

    const status = await readModelStatus({ deps });
    const code = await runModelCommand({ command: { kind: "status" }, deps });

    assert.equal(status.kind, "supported");
    assert.equal(code, 0);
    assert.match(output.text, /partially installed \(interrupted\)/);
  });

  it("prints one line and exits non-zero on an unsupported machine", async () => {
    const rootDir = tempDir();
    const { deps, output } = harness({ rootDir, platform: "linux", arch: "arm64" });

    const code = await runModelCommand({ command: { kind: "status" }, deps });

    assert.notEqual(code, 0);
    assert.deepEqual(output.errors, ["the vision model has no build for this machine (linux-arm64)"]);
  });
});

describe("model remove", () => {
  it("removes the cache folder and is safe to run twice", async () => {
    const rootDir = tempDir();
    installOnDisk({ rootDir });

    const first = await runModelCommand({ command: { kind: "remove" }, deps: harness({ rootDir }).deps });
    const second = await runModelCommand({ command: { kind: "remove" }, deps: harness({ rootDir }).deps });

    assert.equal(first, 0);
    assert.equal(second, 0);
    const status = await readModelStatus({ deps: harness({ rootDir }).deps });
    assert.equal(status.kind === "supported" ? status.cache.state : "unsupported", "missing");
  });

  it("says so when there is nothing to remove", async () => {
    const rootDir = join(tempDir(), "absent");
    const { deps, output } = harness({ rootDir });

    const code = await runModelCommand({ command: { kind: "remove" }, deps });

    assert.equal(code, 0);
    assert.match(output.text, /No vision model to remove/);
  });
});

describe("progress output", () => {
  it("prints percentage lines at most once per 10% when stdout is not a terminal", async () => {
    const rootDir = tempDir();
    const stepping: DownloadFunction = async (params) => {
      for (const fraction of [0.05, 0.12, 0.3, 0.55, 0.99]) {
        const progress: LocalVisionDownloadProgress = {
          artifact: params.artifact,
          receivedBytes: Math.floor(params.artifact.sizeBytes * fraction),
          totalBytes: params.artifact.sizeBytes,
          phase: "downloading",
        };
        params.onProgress?.(progress);
      }
      return installedResult({ artifact: params.artifact, rootDir: params.rootDir });
    };
    const { deps, output } = harness({ rootDir, download: stepping });

    const code = await runModelCommand({ command: { kind: "install" }, deps });

    assert.equal(code, 0);
    const percentages = linesOf({ output })
      .map((line) => /^Vision model: (\d+)%$/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => Number(match[1]));
    assert.ok(percentages.length > 0, "some percentage lines are printed");
    for (const percent of percentages) {
      assert.equal(percent % 10, 0, `printed ${percent}%, which is not a 10% step`);
    }
    assert.deepEqual(percentages, [...percentages].sort((left, right) => left - right));
    assert.equal(new Set(percentages).size, percentages.length);
  });

  it("draws one redrawn bar line on a terminal", async () => {
    const rootDir = tempDir();
    const { deps, output } = harness({ rootDir, isTerminal: true });

    const code = await runModelCommand({ command: { kind: "install" }, deps });

    assert.equal(code, 0);
    assert.match(output.text, /\r\[#*-*\]/, "the bar is redrawn in place");
    assert.doesNotMatch(output.text, /^Vision model: \d+%$/m, "no percentage lines on a terminal");
  });
});

/** Writes every selected artifact at its pinned size, so `isArtifactInstalled` accepts the cache. */
function installOnDisk({ rootDir }: { rootDir: string }): void {
  for (const artifact of [DARWIN_SERVER, MODEL_FILE, PROJECTOR_FILE]) {
    const path =
      artifact.kind === "server"
        ? artifactExecutablePath({ rootDir, artifact })
        : artifactInstallPath({ rootDir, artifact });
    if (path === null) {
      throw new Error(`test server artifact ${artifact.kind} has no archivePath`);
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.alloc(artifact.sizeBytes));
  }
}

/** Keeps the byte total in one place: the tests read it in the up-front size assertion. */
assert.equal(
  DARWIN_SERVER.sizeBytes + MODEL_FILE.sizeBytes + PROJECTOR_FILE.sizeBytes,
  DARWIN_TOTAL_BYTES,
  "the manifest sizes behind the 2 KB assertion changed",
);
