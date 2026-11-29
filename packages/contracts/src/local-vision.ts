import * as z from "zod";

/**
 * Local vision model contracts. The pinned manifest the CLI downloads and verifies, and the
 * progress it reports while doing so. The URLs are fixed at build time; a run never fetches
 * anything else.
 */

export const LocalVisionArtifactKindSchema = z.enum(["server", "model", "projector"]);
export type LocalVisionArtifactKind = z.infer<typeof LocalVisionArtifactKindSchema>;

/** `any` artifacts are shared by every platform; the rest are pinned per OS and architecture. */
export const LocalVisionPlatformSchema = z.enum([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "win32-x64",
  "any",
]);
export type LocalVisionPlatform = z.infer<typeof LocalVisionPlatformSchema>;

export const LocalVisionArtifactSchema = z.strictObject({
  kind: LocalVisionArtifactKindSchema,
  platform: LocalVisionPlatformSchema,
  /** HTTPS only: the download never falls back to plain HTTP. */
  url: z.url({ protocol: /^https$/ }),
  sizeBytes: z.number().int().positive(),
  /** Lowercase hex SHA-256 of the downloaded file; a mismatch means the file is discarded. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** Path of the executable inside a `server` archive; null for model and projector files. */
  archivePath: z.string().min(1).nullable(),
});
export type LocalVisionArtifact = z.infer<typeof LocalVisionArtifactSchema>;

/** One pinned model release: the llama.cpp build plus every file it needs. */
export const LocalVisionManifestSchema = z.strictObject({
  /** Shown in logs and step records, for example "UI-Venus-1.5-2B Q4_K_M". */
  modelLabel: z.string().min(1),
  llamaBuild: z.string().min(1),
  artifacts: z.array(LocalVisionArtifactSchema).min(1),
});
export type LocalVisionManifest = z.infer<typeof LocalVisionManifestSchema>;

export const LocalVisionDownloadPhaseSchema = z.enum([
  "downloading",
  "verifying",
  "extracting",
  "ready",
  "failed",
]);
export type LocalVisionDownloadPhase = z.infer<typeof LocalVisionDownloadPhaseSchema>;

/** Reported while one artifact is fetched, verified and installed. */
export const LocalVisionDownloadProgressSchema = z.strictObject({
  artifact: LocalVisionArtifactSchema,
  receivedBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  phase: LocalVisionDownloadPhaseSchema,
});
export type LocalVisionDownloadProgress = z.infer<typeof LocalVisionDownloadProgressSchema>;
