import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RouteMapSchema } from "@sentra/contracts";
import type { RouteMap } from "@sentra/contracts";
import { writeJsonAtomic } from "../run/run-folder";
import { discoverRepoRoutes } from "./repo-routes";

export interface CachedRepoRoutesParams {
  repoPath: string;
  runId: string;
  appUrl: string;
  /** Source-manifest hash of the run; null skips the cache. */
  sourceHash: string | null;
}

interface CacheEntry {
  key: string;
  routeMap: RouteMap;
}

function extractorHash(): string {
  try {
    return createHash("sha256").update(readFileSync(fileURLToPath(new URL("./repo-routes.ts", import.meta.url)))).digest("hex").slice(0, 16);
  } catch {
    return "unversioned";
  }
}

const EXTRACTOR_HASH = extractorHash();
const memory = new Map<string, RouteMap>();

function cachePathOf({ repoPath }: { repoPath: string }): string {
  return join(repoPath, ".sentra", "cache", "routes.json");
}

function readCacheFile({ path, key }: { path: string; key: string }): RouteMap | null {
  try {
    const entry = JSON.parse(readFileSync(path, "utf8")) as Partial<CacheEntry>;
    return entry.key === key ? RouteMapSchema.parse(entry.routeMap) : null;
  } catch {
    return null;
  }
}

/** Route extraction keyed by source-manifest hash, app URL and extractor version; a hit costs one file read. */
export async function discoverRepoRoutesCached({ repoPath, runId, appUrl, sourceHash }: CachedRepoRoutesParams): Promise<RouteMap> {
  if (sourceHash === null) {
    return discoverRepoRoutes({ repoPath, runId, appUrl });
  }
  const key = createHash("sha256").update(`${repoPath}\0${appUrl}\0${sourceHash}\0${EXTRACTOR_HASH}`).digest("hex");
  const path = cachePathOf({ repoPath });
  const cached = memory.get(key) ?? readCacheFile({ path, key });
  if (cached !== null) {
    memory.set(key, cached);
    return { ...cached, runId };
  }
  const routeMap = await discoverRepoRoutes({ repoPath, runId, appUrl });
  memory.set(key, routeMap);
  mkdirSync(join(repoPath, ".sentra", "cache"), { recursive: true });
  writeJsonAtomic({ path, value: { key, routeMap } satisfies CacheEntry });
  return routeMap;
}
