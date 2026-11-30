import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, link, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { LocalVisionArtifact, LocalVisionImportResult } from "@sentra/contracts";
import { artifactInstallPath, artifactPartialPath, isArtifactInstalled } from "./cache";
import { downloadArtifact } from "./download";

/**
 * Local import: puts a pinned artifact into the cache from a directory on this machine, after its
 * size and SHA-256 match the manifest (index question 8). Nothing is fetched and nothing is uploaded.
 *
 * Model and projector files are hard-linked into the cache when the source is on the same volume,
 * so a 1 GB weight file is not duplicated; a copy is the fallback. The server archive is verified,
 * then installed through the normal extraction path of `downloadArtifact`, which never reaches the
 * network here because the verified archive is already complete.
 */

/** Source search depth below the given directory: `<dir>`, `<dir>/gguf`, `<dir>/server`. */
const MAX_SEARCH_DEPTH = 2;
const SKIPPED_DIRECTORIES: readonly string[] = ["node_modules", ".git"];

export interface ImportArtifactParams {
  artifact: LocalVisionArtifact;
  rootDir: string;
  /** Directory searched for the file, at most two levels deep. */
  sourceDir: string;
  log?: (line: string) => void;
  /** Platform override for the server extraction; tests only. */
  platform?: NodeJS.Platform;
  arch?: string;
}

interface FindSourceParams {
  artifact: LocalVisionArtifact;
  sourceDir: string;
}

interface WalkParams {
  directory: string;
  depth: number;
  visit: (path: string) => Promise<void>;
}

function urlFileName({ artifact }: { artifact: LocalVisionArtifact }): string {
  return basename(new URL(artifact.url).pathname);
}

async function walkFiles({ directory, depth, visit }: WalkParams): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isFile()) {
      await visit(path);
    } else if (entry.isDirectory() && depth < MAX_SEARCH_DEPTH && !SKIPPED_DIRECTORIES.includes(entry.name)) {
      await walkFiles({ directory: path, depth: depth + 1, visit });
    }
  }
}

/** A file of the pinned size wins; a file named like the pinned URL is the fallback, so a wrong-size copy reports a mismatch. */
async function findSourceFile({ artifact, sourceDir }: FindSourceParams): Promise<string | null> {
  const expectedName = urlFileName({ artifact });
  const found: { bySize: string | null; byName: string | null } = { bySize: null, byName: null };
  await walkFiles({
    directory: sourceDir,
    depth: 0,
    visit: async (path) => {
      if (found.bySize === null && (await stat(path)).size === artifact.sizeBytes) {
        found.bySize = path;
      }
      if (found.byName === null && basename(path) === expectedName) {
        found.byName = path;
      }
    },
  });
  return found.bySize ?? found.byName;
}

function sha256OfFile({ path }: { path: string }): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("error", reject);
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.on("end", () => {
      resolve(hash.digest("hex"));
    });
  });
}

/** Hard link first (no extra disk), copy when the volumes differ. The target appears atomically. */
async function placeFile({ source, target }: { source: string; target: string }): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const staging = `${target}.${process.pid}.import`;
  await rm(staging, { force: true });
  try {
    await link(source, staging);
  } catch {
    await copyFile(source, staging);
  }
  await rename(staging, target);
}

/** A verified archive is complete, so the downloader never reaches for the network; this makes that certain. */
function refuseNetwork(): Promise<Response> {
  return Promise.reject(new Error("local import never uses the network"));
}

export async function importArtifact({ artifact, rootDir, sourceDir, log = () => {}, platform, arch }: ImportArtifactParams): Promise<LocalVisionImportResult> {
  if (await isArtifactInstalled({ rootDir, artifact })) {
    log(`${artifact.kind} already installed, nothing to import`);
    return { status: "imported", artifact };
  }
  const sourcePath = await findSourceFile({ artifact, sourceDir });
  if (sourcePath === null) {
    return { status: "missing-file", artifact, expectedPath: join(sourceDir, urlFileName({ artifact })) };
  }
  log(`verifying ${sourcePath}`);
  const actualSha256 = await sha256OfFile({ path: sourcePath });
  if (actualSha256 !== artifact.sha256) {
    return { status: "sha-mismatch", artifact, expectedSha256: artifact.sha256, actualSha256 };
  }
  if (artifact.kind === "server") {
    await placeFile({ source: sourcePath, target: artifactPartialPath({ rootDir, artifact }) });
    const installed = await downloadArtifact({ artifact, rootDir, log, deps: { fetch: refuseNetwork, platform, arch } });
    if (installed.kind === "failed") {
      return { status: "missing-file", artifact, expectedPath: `${sourcePath} (${installed.reason})` };
    }
    return { status: "imported", artifact };
  }
  await placeFile({ source: sourcePath, target: artifactInstallPath({ rootDir, artifact }) });
  log(`${artifact.kind} imported from ${sourcePath}`);
  return { status: "imported", artifact };
}
