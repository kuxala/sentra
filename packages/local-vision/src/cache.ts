import { readdir, rm, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import type { LocalVisionArtifact, LocalVisionPlatform } from "@sentra/contracts";

/**
 * Where the pinned vision-model files live on disk, what is already there, and how to remove it.
 *
 * Layout under the cache root:
 * - model and projector: one file each, named after the artifact URL;
 * - server: an extracted directory holding the executable and the shared libraries it loads;
 * - `.partial/`: in-flight downloads. They never count as installed.
 *
 * Status is decided from size on disk, not from checksums: hashing 2.1 GB on every CLI start would
 * be slower than the thing it protects. The checksum decides acceptance once, at download time.
 */

const CACHE_FOLDER_MACOS = join("Library", "Caches", "sentra-qa", "models");
const CACHE_FOLDER_LINUX = ".cache";
const PARTIAL_DIRECTORY = ".partial";
const MODEL_DIRECTORY_ENV = "SENTRA_MODEL_DIR";

/** Injected so every path branch is testable without touching the real home directory. */
export interface CacheEnvironment {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  homeDir: string;
}

export type CacheDirectorySource = "environment" | "platform";

export interface CacheDirectory {
  rootDir: string;
  /** `environment` when `SENTRA_MODEL_DIR` decided the path, `platform` otherwise. */
  source: CacheDirectorySource;
}

export type ArtifactState = "installed" | "partial" | "missing";

export interface CachedArtifact {
  artifact: LocalVisionArtifact;
  /** Absolute path of the installed file, or of the extracted server directory. */
  path: string;
  /** Absolute path of the llama-server executable; null for model and projector. */
  executablePath: string | null;
  state: ArtifactState;
  /** Bytes on disk for this artifact, including a kept partial download. */
  bytesOnDisk: number;
}

export interface CacheStatus {
  rootDir: string;
  source: CacheDirectorySource;
  state: ArtifactState;
  bytesUsed: number;
  artifacts: CachedArtifact[];
}

export type CacheRemoval =
  | { kind: "removed"; rootDir: string; bytesFreed: number }
  | { kind: "missing"; rootDir: string };

export interface ResolveCacheDirectoryParams {
  environment?: Partial<CacheEnvironment>;
}

export interface ResolveArtifactPlatformParams {
  platform: NodeJS.Platform;
  arch: string;
}

export interface SelectArtifactsParams {
  artifacts: readonly LocalVisionArtifact[];
  platform: LocalVisionPlatform;
}

export interface ArtifactPathParams {
  rootDir: string;
  artifact: LocalVisionArtifact;
}

export interface ReadCacheStatusParams {
  directory: CacheDirectory;
  artifacts: readonly LocalVisionArtifact[];
}

export interface RemoveCacheParams {
  directory: CacheDirectory;
}

interface PathApi {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
}

function platformPath({ platform }: { platform: NodeJS.Platform }): PathApi {
  return platform === "win32" ? win32 : posix;
}

/** Absolute cache root for this OS, or `SENTRA_MODEL_DIR` when it is set and not blank. */
export function resolveCacheDirectory({ environment = {} }: ResolveCacheDirectoryParams = {}): CacheDirectory {
  const platform = environment.platform ?? process.platform;
  const env = environment.env ?? process.env;
  const homeDir = environment.homeDir ?? homedir();
  const path = platformPath({ platform });

  const override = env[MODEL_DIRECTORY_ENV]?.trim();
  if (override !== undefined && override.length > 0) {
    return { rootDir: path.resolve(override), source: "environment" };
  }
  return { rootDir: cacheRootForPlatform({ platform, env, homeDir, path }), source: "platform" };
}

interface CacheRootParams {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  homeDir: string;
  path: PathApi;
}

function cacheRootForPlatform({ platform, env, homeDir, path }: CacheRootParams): string {
  if (platform === "win32") {
    const localAppData = env["LOCALAPPDATA"]?.trim();
    const base = localAppData !== undefined && localAppData.length > 0 ? localAppData : join(homeDir, "AppData", "Local");
    return path.join(base, "sentra-qa", "Cache", "models");
  }
  if (platform === "darwin") {
    return join(homeDir, CACHE_FOLDER_MACOS);
  }
  const xdgCacheHome = env["XDG_CACHE_HOME"]?.trim();
  const base = xdgCacheHome !== undefined && xdgCacheHome.length > 0 ? xdgCacheHome : join(homeDir, CACHE_FOLDER_LINUX);
  return path.join(base, "sentra-qa", "models");
}

/** The platform key the manifest uses for this machine, or null when the model is not built for it. */
export function resolveArtifactPlatform({ platform, arch }: ResolveArtifactPlatformParams): LocalVisionPlatform | null {
  if (platform === "darwin") {
    return arch === "arm64" ? "darwin-arm64" : arch === "x64" ? "darwin-x64" : null;
  }
  if (platform === "linux") {
    return arch === "x64" ? "linux-x64" : null;
  }
  if (platform === "win32") {
    return arch === "x64" ? "win32-x64" : null;
  }
  return null;
}

/** The artifacts this machine needs: its server build plus the platform-independent weights. */
export function selectArtifacts({ artifacts, platform }: SelectArtifactsParams): LocalVisionArtifact[] {
  return artifacts.filter((artifact) => artifact.platform === platform || artifact.platform === "any");
}

function sanitizeFileName({ name }: { name: string }): string | null {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "");
  return cleaned.length > 0 ? cleaned : null;
}

function artifactUrlName({ artifact }: { artifact: LocalVisionArtifact }): string {
  const pathname = new URL(artifact.url).pathname;
  const lastSegment = pathname.split("/").pop() ?? "";
  let decoded = lastSegment;
  try {
    decoded = decodeURIComponent(lastSegment);
  } catch {
    decoded = lastSegment;
  }
  return sanitizeFileName({ name: decoded }) ?? `${artifact.kind}-${artifact.sha256.slice(0, 12)}.bin`;
}

/** Directory name for an extracted server build; pinned per platform and checksum. */
function serverDirectoryName({ artifact }: { artifact: LocalVisionArtifact }): string {
  return `llama-server-${artifact.platform}-${artifact.sha256.slice(0, 8)}`;
}

/** File (or directory) an installed artifact occupies inside the cache. */
export function artifactInstallPath({ rootDir, artifact }: ArtifactPathParams): string {
  if (artifact.kind === "server") {
    return join(rootDir, serverDirectoryName({ artifact }));
  }
  return join(rootDir, artifactUrlName({ artifact }));
}

/** `llama-server` path inside the extracted server directory; null for model and projector. */
export function artifactExecutablePath({ rootDir, artifact }: { rootDir: string; artifact: LocalVisionArtifact }): string | null {
  if (artifact.kind !== "server" || artifact.archivePath === null) {
    return null;
  }
  return join(artifactInstallPath({ rootDir, artifact }), ...artifact.archivePath.split("/").filter((part) => part.length > 0));
}

/** In-flight download file. Names include the pinned checksum so a pin change never resumes old bytes. */
export function artifactPartialPath({ rootDir, artifact }: ArtifactPathParams): string {
  const base = artifact.kind === "server" ? `${serverDirectoryName({ artifact })}.zip` : artifactUrlName({ artifact });
  return join(rootDir, PARTIAL_DIRECTORY, `${base}.${artifact.sha256.slice(0, 12)}.part`);
}

/** Scratch directory an archive is extracted into before it is moved into place. */
export function artifactExtractionPath({ rootDir, artifact }: ArtifactPathParams): string {
  return join(rootDir, PARTIAL_DIRECTORY, `${serverDirectoryName({ artifact })}.extract`);
}

async function statOrNull({ path }: { path: string }): Promise<Stats | null> {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

async function directoryBytes({ path }: { path: string }): Promise<number> {
  let entries;
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    const childPath = join(path, entry.name);
    if (entry.isDirectory()) {
      total += await directoryBytes({ path: childPath });
    } else if (entry.isFile()) {
      total += (await statOrNull({ path: childPath }))?.size ?? 0;
    }
  }
  return total;
}

/** True only for a complete artifact: exact size for files, a non-empty executable for servers. */
export async function isArtifactInstalled({ rootDir, artifact }: { rootDir: string; artifact: LocalVisionArtifact }): Promise<boolean> {
  if (artifact.kind === "server") {
    const executablePath = artifactExecutablePath({ rootDir, artifact });
    if (executablePath === null) {
      return false;
    }
    const executable = await statOrNull({ path: executablePath });
    return executable !== null && executable.isFile() && executable.size > 0;
  }
  const file = await statOrNull({ path: artifactInstallPath({ rootDir, artifact }) });
  return file !== null && file.isFile() && file.size === artifact.sizeBytes;
}

async function inspectArtifact({ rootDir, artifact }: ArtifactPathParams): Promise<CachedArtifact> {
  const path = artifactInstallPath({ rootDir, artifact });
  const executablePath = artifactExecutablePath({ rootDir, artifact });
  const partial = await statOrNull({ path: artifactPartialPath({ rootDir, artifact }) });
  const partialBytes = partial !== null && partial.isFile() ? partial.size : 0;

  if (artifact.kind === "server") {
    const executable = executablePath === null ? null : await statOrNull({ path: executablePath });
    const installed = executable !== null && executable.isFile() && executable.size > 0;
    const directoryBytesOnDisk = await directoryBytes({ path });
    if (installed) {
      return { artifact, path, executablePath, state: "installed", bytesOnDisk: directoryBytesOnDisk + partialBytes };
    }
    const directory = await statOrNull({ path });
    const state: ArtifactState = directory !== null || partialBytes > 0 ? "partial" : "missing";
    return { artifact, path, executablePath, state, bytesOnDisk: directoryBytesOnDisk + partialBytes };
  }

  const file = await statOrNull({ path });
  const fileBytes = file !== null && file.isFile() ? file.size : 0;
  const installed = file !== null && file.isFile() && file.size === artifact.sizeBytes;
  const bytesOnDisk = fileBytes + partialBytes;
  if (installed) {
    return { artifact, path, executablePath: null, state: "installed", bytesOnDisk };
  }
  const state: ArtifactState = file !== null || partialBytes > 0 ? "partial" : "missing";
  return { artifact, path, executablePath: null, state, bytesOnDisk };
}

export async function readCacheStatus({ directory, artifacts }: ReadCacheStatusParams): Promise<CacheStatus> {
  const inspected: CachedArtifact[] = [];
  for (const artifact of artifacts) {
    inspected.push(await inspectArtifact({ rootDir: directory.rootDir, artifact }));
  }
  const bytesUsed = inspected.reduce((total, entry) => total + entry.bytesOnDisk, 0);
  const state: ArtifactState =
    inspected.length > 0 && inspected.every((entry) => entry.state === "installed")
      ? "installed"
      : inspected.every((entry) => entry.state === "missing")
        ? "missing"
        : "partial";
  return { rootDir: directory.rootDir, source: directory.source, state, bytesUsed, artifacts: inspected };
}

/** Deletes the whole cache root. Missing is success, so calling it twice is safe. */
export async function removeCache({ directory }: RemoveCacheParams): Promise<CacheRemoval> {
  const root = await statOrNull({ path: directory.rootDir });
  if (root === null) {
    return { kind: "missing", rootDir: directory.rootDir };
  }
  const bytesFreed = await directoryBytes({ path: directory.rootDir });
  await rm(directory.rootDir, { recursive: true, force: true });
  return { kind: "removed", rootDir: directory.rootDir, bytesFreed };
}
