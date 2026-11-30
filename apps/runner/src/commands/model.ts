import { isAbsolute } from "node:path";
import { LOCAL_VISION_MANIFEST, importArtifact, resolveArtifactPlatform, resolveCacheDirectory, selectArtifacts } from "@sentra/local-vision";
import type { LocalVisionImportResult } from "@sentra/contracts";
import { readVisionStatus } from "../vision/vision-service";
import type { CommandHandler } from "./registry";

/** `model status`: cache state per artifact plus the daemon's local server state. */
export function createModelStatusHandler(): CommandHandler<"model status"> {
  return async () => ({ ok: true, result: await readVisionStatus() });
}

/**
 * `model import`: size and SHA-256 are checked against the pinned manifest, then the files go into the cache
 * (hard-linked when possible). Nothing is downloaded or uploaded. One result per artifact for this machine.
 */
export function createModelImportHandler(): CommandHandler<"model import"> {
  return async (request) => {
    if (!isAbsolute(request.path)) {
      return { ok: false, error: { code: "invalid-request", message: "model import needs an absolute directory path" } };
    }
    const platform = resolveArtifactPlatform({ platform: process.platform, arch: process.arch });
    if (platform === null) {
      return { ok: false, error: { code: "unsupported-platform", message: `no vision model build for ${process.platform}-${process.arch}` } };
    }
    const { rootDir } = resolveCacheDirectory();
    const results: LocalVisionImportResult[] = [];
    for (const artifact of selectArtifacts({ artifacts: LOCAL_VISION_MANIFEST.artifacts, platform })) {
      results.push(await importArtifact({ artifact, rootDir, sourceDir: request.path }));
    }
    return { ok: true, result: { results } };
  };
}
