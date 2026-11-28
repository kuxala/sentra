import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { RunResources } from "@sentra/contracts";
import { runGit } from "./git-exec";

type WorktreeEntry = RunResources["worktrees"][number];
export type DependencyLink = WorktreeEntry["dependencyLinks"][number];

/** Result of linking dependencies into a worktree. `none` = the checkout has no installed dependencies to link. */
export type DependencyLinkOutcome =
  | { status: "none"; links: DependencyLink[] }
  | { status: "linked"; links: DependencyLink[] }
  | { status: "incompatible"; links: DependencyLink[]; reason: string };

const LOCKFILE_NAMES: readonly string[] = ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock"];
/** Tool caches that tools WRITE into node_modules; linking them would write through into the developer's tree. */
const WRITABLE_CACHE_ENTRIES: readonly string[] = [".vite", ".vite-temp", ".cache", ".tmp"];

function isInside({ parent, child }: { parent: string; child: string }): boolean {
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith(sep);
}

/** Directories that hold a tracked `package.json` and an installed `node_modules` in the developer checkout. */
async function installedPackageDirs({ repoPath, commitSha }: { repoPath: string; commitSha: string }): Promise<string[]> {
  const listed = await runGit({ cwd: repoPath, args: ["ls-tree", "-r", "-z", "--name-only", commitSha] });
  if (!listed.ok) {
    return [];
  }
  const dirs: string[] = [];
  for (const path of listed.stdout.split("\0")) {
    if (path === "package.json" || path.endsWith("/package.json")) {
      const dir = path === "package.json" ? "" : path.slice(0, -"/package.json".length);
      if (!dir.split("/").includes("node_modules") && existsSync(join(repoPath, dir, "node_modules"))) {
        dirs.push(dir);
      }
    }
  }
  return dirs;
}

/**
 * Compatible means the developer's installed dependencies were installed from the same manifests as the recorded
 * commit: every package.json and lockfile in the package directories is identical in the developer's working tree and
 * at the commit. A dirty manifest means the installed tree may not match, so nothing is linked.
 */
async function manifestsMatchCommit({ repoPath, commitSha, dirs }: { repoPath: string; commitSha: string; dirs: string[] }): Promise<string | null> {
  const pathspecs = dirs.flatMap((dir) => ["package.json", ...LOCKFILE_NAMES].map((name) => (dir === "" ? name : `${dir}/${name}`)));
  const diff = await runGit({ cwd: repoPath, args: ["diff", "--name-only", commitSha, "--", ...pathspecs] });
  if (!diff.ok) {
    return `could not compare dependency manifests: ${diff.detail}`;
  }
  const changed = diff.stdout.split("\n").filter((line) => line !== "");
  return changed.length === 0 ? null : `dependency manifests differ from the recorded commit: ${changed.join(", ")}`;
}

interface LinkContext {
  repoPath: string;
  worktreePath: string;
  links: DependencyLink[];
  now: () => Date;
}

function recordLink({ context, name, target, kind }: { context: LinkContext; name: string; target: string; kind: DependencyLink["kind"] }): void {
  context.links.push({ name, target, kind, createdAt: context.now().toISOString() });
}

/** If `entryPath` is a symlink that resolves to a directory of this repository (outside node_modules), returns its repo-relative path. */
function workspaceTarget({ context, entryPath }: { context: LinkContext; entryPath: string }): string | null {
  try {
    if (!lstatSync(entryPath).isSymbolicLink()) {
      return null;
    }
    const real = realpathSync(entryPath);
    const repoReal = realpathSync(context.repoPath);
    if (!isInside({ parent: repoReal, child: real }) || relative(repoReal, real).split(sep).includes("node_modules")) {
      return null;
    }
    return relative(repoReal, real);
  } catch {
    return null;
  }
}

function linkEntry({
  context,
  sourceDir,
  targetDir,
  name,
  logicalDir,
}: {
  context: LinkContext;
  sourceDir: string;
  targetDir: string;
  name: string;
  /** Repo-relative path of the directory being populated, for the journal. */
  logicalDir: string;
}): void {
  const sourcePath = join(sourceDir, name);
  const targetPath = join(targetDir, name);
  const logicalName = join(logicalDir, name);
  const workspace = workspaceTarget({ context, entryPath: sourcePath });
  if (workspace !== null) {
    // A workspace package must resolve to the worktree's own copy, never to the developer's (possibly dirty) one.
    const inWorktree = join(context.worktreePath, workspace);
    if (existsSync(inWorktree)) {
      const target = relative(dirname(targetPath), inWorktree);
      symlinkSync(target, targetPath);
      recordLink({ context, name: logicalName, target, kind: "workspace-package" });
    }
    return;
  }
  if (name.startsWith("@") && lstatSync(sourcePath).isDirectory()) {
    const children = readdirSync(sourcePath);
    if (children.some((child) => workspaceTarget({ context, entryPath: join(sourcePath, child) }) !== null)) {
      mkdirSync(targetPath, { recursive: true });
      for (const child of children) {
        linkEntry({ context, sourceDir: sourcePath, targetDir: targetPath, name: child, logicalDir: logicalName });
      }
      return;
    }
  }
  const target = realpathSync(sourcePath);
  symlinkSync(target, targetPath);
  recordLink({ context, name: logicalName, target, kind: "root-entry" });
}

/**
 * Creates `<worktree>/<dir>/node_modules` as a REAL directory whose entries are per-entry symlinks into the developer's
 * installed tree (P0: a whole-directory link makes workspace packages resolve to the developer's tree and is unsafe).
 * Workspace packages link back into the worktree. Tool caches are not linked so nothing is written through a link.
 * Never installs or upgrades anything.
 */
export async function linkDependencies({
  repoPath,
  worktreePath,
  commitSha,
  now,
}: {
  repoPath: string;
  worktreePath: string;
  commitSha: string;
  now: () => Date;
}): Promise<DependencyLinkOutcome> {
  const dirs = await installedPackageDirs({ repoPath, commitSha });
  if (dirs.length === 0) {
    return { status: "none", links: [] };
  }
  const mismatch = await manifestsMatchCommit({ repoPath, commitSha, dirs });
  if (mismatch !== null) {
    return { status: "incompatible", links: [], reason: mismatch };
  }
  const context: LinkContext = { repoPath: resolve(repoPath), worktreePath: resolve(worktreePath), links: [], now };
  for (const dir of dirs) {
    const sourceDir = join(repoPath, dir, "node_modules");
    const targetDir = join(worktreePath, dir, "node_modules");
    if (existsSync(targetDir)) {
      return { status: "incompatible", links: context.links, reason: `${join(dir, "node_modules")} is already tracked in the checkout` };
    }
    mkdirSync(targetDir, { recursive: true });
    for (const name of readdirSync(sourceDir)) {
      if (WRITABLE_CACHE_ENTRIES.includes(name) || (name.startsWith(".") && name !== ".bin")) {
        continue;
      }
      linkEntry({ context, sourceDir, targetDir, name, logicalDir: join(dir, "node_modules") });
    }
  }
  return { status: "linked", links: context.links };
}

/** Test/diagnostic helper: where a link in the worktree points (absolute), or null when it is not a symlink. */
export function readLinkTarget({ linkPath }: { linkPath: string }): string | null {
  try {
    return resolve(dirname(linkPath), readlinkSync(linkPath));
  } catch {
    return null;
  }
}
