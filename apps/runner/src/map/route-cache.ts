import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RouteMapSchema, SourceManifestSchema } from "@sentra/contracts";
import type { RouteMap } from "@sentra/contracts";
import { writeJsonAtomic } from "../run/run-folder";
import { discoverRepoRoutes, isRouteSourcePath } from "./repo-routes";

export interface CachedRepoRoutesParams {
  repoPath: string;
  runId: string;
  appUrl: string;
  /** The run's `source-manifest.json`; null skips the cache. */
  manifestPath: string | null;
  /** Folders of one app of a multi-app config; absent scans the whole repo. */
  sourceRoots?: readonly string[];
}

interface CacheEntry {
  key: string;
  routeMap: RouteMap;
}

interface CacheFile {
  entries: CacheEntry[];
}

const MAX_CACHE_ENTRIES = 4;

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

function routeInputHashOf({ manifestPath }: { manifestPath: string }): string | null {
  try {
    const manifest = SourceManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
    const inputs = Object.keys(manifest).filter(isRouteSourcePath).sort().map((path) => `${path}\0${manifest[path]}`);
    return createHash("sha256").update(inputs.join("\n")).digest("hex");
  } catch {
    return null;
  }
}

function readCacheEntries({ path }: { path: string }): CacheEntry[] {
  try {
    const file = JSON.parse(readFileSync(path, "utf8")) as Partial<CacheFile>;
    return Array.isArray(file.entries) ? file.entries : [];
  } catch {
    return [];
  }
}

function cachedRouteMap({ entries, key }: { entries: CacheEntry[]; key: string }): RouteMap | null {
  const parsed = RouteMapSchema.safeParse(entries.find((entry) => entry.key === key)?.routeMap);
  return parsed.success ? parsed.data : null;
}

/** Route extraction keyed by the content of the files the extractor reads, app URL and extractor version. */
export async function discoverRepoRoutesCached({ repoPath, runId, appUrl, manifestPath, sourceRoots }: CachedRepoRoutesParams): Promise<RouteMap> {
  const inputHash = manifestPath === null ? null : routeInputHashOf({ manifestPath });
  if (inputHash === null) {
    return discoverRepoRoutes({ repoPath, runId, appUrl, sourceRoots });
  }
  const roots = sourceRoots === undefined ? "" : [...sourceRoots].sort().join("\n");
  const key = createHash("sha256").update(`${repoPath}\0${appUrl}\0${roots}\0${inputHash}\0${EXTRACTOR_HASH}`).digest("hex");
  const path = cachePathOf({ repoPath });
  const entries = readCacheEntries({ path });
  const cached = memory.get(key) ?? cachedRouteMap({ entries, key });
  if (cached !== null) {
    memory.set(key, cached);
    return { ...cached, runId };
  }
  const routeMap = await discoverRepoRoutes({ repoPath, runId, appUrl, sourceRoots });
  memory.set(key, routeMap);
  mkdirSync(join(repoPath, ".sentra", "cache"), { recursive: true });
  const kept = entries.filter((entry) => entry.key !== key).slice(0, MAX_CACHE_ENTRIES - 1);
  writeJsonAtomic({ path, value: { entries: [{ key, routeMap }, ...kept] } satisfies CacheFile });
  return routeMap;
}
