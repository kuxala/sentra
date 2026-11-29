import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LocalVisionDownloadProgress, LocalVisionManifest } from "./local-vision.js";
import {
  LocalVisionDownloadProgressSchema,
  LocalVisionManifestSchema,
} from "./local-vision.js";

// Run with `npx tsx --test packages/contracts/src/local-vision.test.ts` when asked. Not run by default.

const sha256 = "a1".repeat(32);

const serverArtifact: LocalVisionManifest["artifacts"][number] = {
  kind: "server",
  platform: "darwin-arm64",
  url: "https://example.com/llama-b6452-bin-macos-arm64.zip",
  sizeBytes: 47_310_112,
  sha256,
  archivePath: "llama-b6452/llama-server",
};

const modelArtifact: LocalVisionManifest["artifacts"][number] = {
  kind: "model",
  platform: "any",
  url: "https://example.com/UI-Venus-1.5-2B-Q4_K_M.gguf",
  sizeBytes: 1_302_660_384,
  sha256,
  archivePath: null,
};

const manifest: LocalVisionManifest = {
  modelLabel: "UI-Venus-1.5-2B Q4_K_M",
  llamaBuild: "b6452",
  artifacts: [serverArtifact, modelArtifact],
};

const progress: LocalVisionDownloadProgress = {
  artifact: modelArtifact,
  receivedBytes: 651_330_192,
  totalBytes: 1_302_660_384,
  phase: "downloading",
};

describe("local vision contracts: manifest", () => {
  it("parses a valid manifest", () => {
    assert.ok(LocalVisionManifestSchema.safeParse(manifest).success);
  });

  it("rejects a sha256 that is not 64 lowercase hex characters", () => {
    const bad = { ...manifest, artifacts: [{ ...modelArtifact, sha256: "ABCDEF" }] };
    assert.equal(LocalVisionManifestSchema.safeParse(bad).success, false);
    const uppercase = { ...manifest, artifacts: [{ ...modelArtifact, sha256: "A".repeat(64) }] };
    assert.equal(LocalVisionManifestSchema.safeParse(uppercase).success, false);
  });

  it("rejects a non-https url", () => {
    const bad = { ...manifest, artifacts: [{ ...modelArtifact, url: "http://example.com/model.gguf" }] };
    assert.equal(LocalVisionManifestSchema.safeParse(bad).success, false);
  });

  it("rejects an unknown platform", () => {
    const bad = { ...manifest, artifacts: [{ ...modelArtifact, platform: "freebsd-arm64" }] };
    assert.equal(LocalVisionManifestSchema.safeParse(bad).success, false);
  });

  it("rejects an unknown artifact kind, an empty list and extra keys", () => {
    assert.equal(
      LocalVisionManifestSchema.safeParse({ ...manifest, artifacts: [{ ...modelArtifact, kind: "weights" }] }).success,
      false,
    );
    assert.equal(LocalVisionManifestSchema.safeParse({ ...manifest, artifacts: [] }).success, false);
    assert.equal(LocalVisionManifestSchema.safeParse({ ...manifest, revision: 1 }).success, false);
  });
});

describe("local vision contracts: download progress", () => {
  it("parses valid progress", () => {
    assert.ok(LocalVisionDownloadProgressSchema.safeParse(progress).success);
    for (const phase of ["verifying", "extracting", "ready", "failed"]) {
      assert.ok(LocalVisionDownloadProgressSchema.safeParse({ ...progress, phase }).success, phase);
    }
  });

  it("rejects an unknown phase", () => {
    assert.equal(LocalVisionDownloadProgressSchema.safeParse({ ...progress, phase: "paused" }).success, false);
  });

  it("rejects negative byte counts and extra keys", () => {
    assert.equal(
      LocalVisionDownloadProgressSchema.safeParse({ ...progress, receivedBytes: -1 }).success,
      false,
    );
    assert.equal(LocalVisionDownloadProgressSchema.safeParse({ ...progress, error: "offline" }).success, false);
  });
});
