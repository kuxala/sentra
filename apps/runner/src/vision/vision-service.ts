import { LOCAL_VISION_MANIFEST, readCacheStatus, resolveArtifactPlatform, resolveCacheDirectory, selectArtifacts } from "@sentra/local-vision";
import type { CacheDirectory, CacheStatus } from "@sentra/local-vision";
import type { LocalModelStatusResult, VisionUnavailableReason } from "@sentra/contracts";
import { ensureVision } from "./ensure-vision";
import type { VisionSetup } from "./ensure-vision";

/**
 * One local vision server per daemon (index Decisions; p5 slice A). The first run that wants it starts it
 * from the cache and every later run reuses it; `llama-server` serialises requests itself. Nothing is ever
 * downloaded here: a missing model is `unavailable` with the import hint, never a fetch.
 */

export const MODEL_IMPORT_HINT = "run `sentra-runner model import --path <dir>`";

export type RunVisionAvailability =
  | { kind: "ready"; url: string }
  | { kind: "unavailable"; reason: VisionUnavailableReason; note: string };

interface ReadyServer {
  url: string;
  stop: () => Promise<void>;
}

let ready: ReadyServer | null = null;
let starting: Promise<VisionSetup> | null = null;

function platformArtifacts(): { directory: CacheDirectory; artifacts: ReturnType<typeof selectArtifacts> } {
  const platform = resolveArtifactPlatform({ platform: process.platform, arch: process.arch });
  return {
    directory: resolveCacheDirectory(),
    artifacts: platform === null ? [] : selectArtifacts({ artifacts: LOCAL_VISION_MANIFEST.artifacts, platform }),
  };
}

/** The cache root and its state for this machine's artifacts. */
export async function readVisionCache(): Promise<{ directory: CacheDirectory; cache: CacheStatus }> {
  const { directory, artifacts } = platformArtifacts();
  return { directory, cache: await readCacheStatus({ directory, artifacts }) };
}

/** `run init` with `localModel: auto`: the running server's address, starting it from the cache the first time. */
export async function acquireVision(): Promise<RunVisionAvailability> {
  if (ready !== null) {
    return { kind: "ready", url: ready.url };
  }
  starting ??= ensureVision({ tests: [], localModel: "auto" }).finally(() => {
    starting = null;
  });
  const setup = await starting;
  if (setup.kind === "ready") {
    ready = { url: setup.url, stop: setup.stop };
    return { kind: "ready", url: setup.url };
  }
  const note = setup.reason === "not-installed" ? `the local vision model is not installed; ${MODEL_IMPORT_HINT}` : setup.message;
  return { kind: "unavailable", reason: setup.reason, note };
}

/** The `model status` server field. Cache state decides `not-installed` versus `installed`. */
export async function readVisionStatus(): Promise<LocalModelStatusResult> {
  const { cache } = await readVisionCache();
  const artifacts = cache.artifacts.map((entry) => ({
    kind: entry.artifact.kind,
    platform: entry.artifact.platform,
    cache: entry.state === "installed" ? ("verified" as const) : entry.state,
  }));
  if (ready !== null) {
    return { artifacts, server: { state: "running", url: ready.url } };
  }
  return { artifacts, server: { state: cache.state === "installed" ? "installed" : "not-installed" } };
}

/** Daemon stop: ends the server this daemon started, if any. Safe to call twice. */
export async function stopVision(): Promise<void> {
  const server = ready;
  ready = null;
  await server?.stop();
}
