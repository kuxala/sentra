import { LocalVisionManifestSchema } from "@sentra/contracts";
import type { LocalVisionManifest } from "@sentra/contracts";

/**
 * Pinned artifacts, copied from P1 (~/dev/personal/sentra-ml/step7_local_gguf/pins.md, llama.cpp b12843).
 *
 * The four llama-server builds are public and verified. The chosen weights are OUR
 * conversion of inclusionAI/UI-Venus-1.5-2B (Q4_K_M + mmproj F16): the third-party
 * GGUF was rejected by the provenance check (81.5% < 95% point agreement), so the
 * reported size and SHA-256 are the local files'. Their download URLs stay
 * `example.invalid` until the user uploads both files to a Hugging Face repo; replace
 * only the two `url` values below after the upload and re-verify the SHA-256.
 */

const PINNED_MANIFEST = {
  modelLabel: "UI-Venus-1.5-2B Q4_K_M",
  llamaBuild: "b12843",
  artifacts: [
    {
      kind: "server",
      platform: "darwin-arm64",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-macos-arm64.tar.gz",
      sizeBytes: 16_960_908,
      sha256: "4804463fe30a0800df83cca3d96f0d5227ef1be6319a7544b70220bfc15c48e4",
      archivePath: "llama-b12843/llama-server",
    },
    {
      kind: "server",
      platform: "darwin-x64",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-macos-x64.tar.gz",
      sizeBytes: 12_693_012,
      sha256: "673affdd509fadf07b73533cf56de24f6ddbc0617b09623ca48616090612a64b",
      archivePath: "llama-b12843/llama-server",
    },
    {
      kind: "server",
      platform: "linux-x64",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-ubuntu-x64.tar.gz",
      sizeBytes: 23_590_717,
      sha256: "742c6c06c363a6f58812d3bef9862a98d3c204ee167cc22edfaa9b1b9e9d386f",
      archivePath: "llama-b12843/llama-server",
    },
    {
      kind: "server",
      platform: "win32-x64",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-win-cpu-x64.zip",
      sizeBytes: 25_413_702,
      sha256: "53cc9a5e7a796398a86b0665ff07a360735ad070ee13e4fdd69f68950ff1b44c",
      archivePath: "llama-server.exe",
    },
    {
      kind: "model",
      platform: "any",
      url: "https://example.invalid/sentra-local-vision/awaiting-huggingface-upload/UI-Venus-1.5-2B-own-Q4_K_M.gguf",
      sizeBytes: 1_282_440_384,
      sha256: "321b315ef3a25ff638ac3b01f18f1a127e228ba5ecb2fd1062903d99b8d7c18a",
      archivePath: null,
    },
    {
      kind: "projector",
      platform: "any",
      url: "https://example.invalid/sentra-local-vision/awaiting-huggingface-upload/mmproj-own-F16.gguf",
      sizeBytes: 819_394_784,
      sha256: "deda310e06eb381163d9709adfd796ba74ed5bff71fae680f8bfa0514df0f018",
      archivePath: null,
    },
  ],
} satisfies LocalVisionManifest;

/** Parsed once at module load, so a malformed manifest fails on import, not mid-download. */
export const LOCAL_VISION_MANIFEST: LocalVisionManifest = LocalVisionManifestSchema.parse(PINNED_MANIFEST);
