import { LocalVisionManifestSchema } from "@sentra/contracts";
import type { LocalVisionManifest } from "@sentra/contracts";

/**
 * PLACEHOLDER MANIFEST — every value below is fake until P1 lands its pins.
 * P1 replaces, for each artifact: `url`, `sizeBytes`, `sha256` and `archivePath`.
 * P1 also replaces the two release strings: `modelLabel` and `llamaBuild`.
 * Until then nothing is downloadable: the URLs point at `example.invalid` and every
 * checksum is 64 zeros, so a real download attempt fails verification instead of
 * silently installing the wrong file.
 */

const PLACEHOLDER_MANIFEST = {
  modelLabel: "PLACEHOLDER — P1 pins replace this (UI-Venus-1.5-2B Q4_K_M)",
  llamaBuild: "PLACEHOLDER — P1 pins replace this (llama.cpp build tag)",
  artifacts: [
    {
      kind: "server",
      platform: "darwin-arm64",
      url: "https://example.invalid/sentra-local-vision/PLACEHOLDER/llama-server-darwin-arm64.zip",
      sizeBytes: 48_211_000,
      sha256: "0000000000000000000000000000000000000000000000000000000000000000",
      archivePath: "llama-server",
    },
    {
      kind: "server",
      platform: "darwin-x64",
      url: "https://example.invalid/sentra-local-vision/PLACEHOLDER/llama-server-darwin-x64.zip",
      sizeBytes: 46_903_000,
      sha256: "0000000000000000000000000000000000000000000000000000000000000000",
      archivePath: "llama-server",
    },
    {
      kind: "server",
      platform: "linux-x64",
      url: "https://example.invalid/sentra-local-vision/PLACEHOLDER/llama-server-linux-x64.zip",
      sizeBytes: 41_318_000,
      sha256: "0000000000000000000000000000000000000000000000000000000000000000",
      archivePath: "llama-server",
    },
    {
      kind: "server",
      platform: "win32-x64",
      url: "https://example.invalid/sentra-local-vision/PLACEHOLDER/llama-server-win32-x64.zip",
      sizeBytes: 52_774_000,
      sha256: "0000000000000000000000000000000000000000000000000000000000000000",
      archivePath: "llama-server.exe",
    },
    {
      kind: "model",
      platform: "any",
      url: "https://example.invalid/sentra-local-vision/PLACEHOLDER/UI-Venus-1.5-2B-PLACEHOLDER-Q4_K_M.gguf",
      sizeBytes: 1_332_000_000,
      sha256: "0000000000000000000000000000000000000000000000000000000000000000",
      archivePath: null,
    },
    {
      kind: "projector",
      platform: "any",
      url: "https://example.invalid/sentra-local-vision/PLACEHOLDER/UI-Venus-1.5-2B-PLACEHOLDER-mmproj-F16.gguf",
      sizeBytes: 804_000_000,
      sha256: "0000000000000000000000000000000000000000000000000000000000000000",
      archivePath: null,
    },
  ],
} satisfies LocalVisionManifest;

/** Parsed once at module load, so a malformed manifest fails on import, not mid-download. */
export const LOCAL_VISION_MANIFEST: LocalVisionManifest = LocalVisionManifestSchema.parse(PLACEHOLDER_MANIFEST);
