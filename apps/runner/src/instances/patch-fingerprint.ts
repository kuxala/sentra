import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { hashFile, hashManifest, isExcludedPath, SOURCE_EXCLUSIONS } from "../run/source-fingerprint";
import type { SourceManifest } from "../run/source-fingerprint";
import { runGit } from "./git-exec";

export type PatchChangeStatus = "added" | "modified" | "deleted" | "untracked";

export interface PatchChange {
  path: string;
  status: PatchChangeStatus;
}

export interface PatchFingerprint {
  /** 16 hex characters over every changed path, its change kind and its content hash. */
  fingerprint: string;
  /** Sorted repo-relative paths: tracked changes plus new untracked source. */
  changedFiles: string[];
  changes: PatchChange[];
  /** True when nothing changed against the recorded commit. */
  empty: boolean;
  headSha: string;
  /** True when the fix author committed in the worktree. The changes are still measured against the recorded commit. */
  headMoved: boolean;
}

/** Git tracks only the executable bit (and symlink-ness, which the content hash already covers). */
async function modeMarker({ worktreePath, path }: { worktreePath: string; path: string }): Promise<string> {
  try {
    const stats = await lstat(join(worktreePath, path));
    return stats.isFile() && (stats.mode & 0o111) !== 0 ? "x" : "-";
  } catch {
    return "-";
  }
}

export type PatchFingerprintResult = { ok: true; patch: PatchFingerprint } | { ok: false; reason: string };

const STATUS_BY_LETTER: Readonly<Record<string, PatchChangeStatus>> = { A: "added", M: "modified", D: "deleted", T: "modified", U: "modified" };

function parseNameStatus({ output }: { output: string }): PatchChange[] {
  const tokens = output.split("\0").filter((token) => token !== "");
  const changes: PatchChange[] = [];
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const letter = (tokens[index] ?? "").charAt(0);
    const path = tokens[index + 1] ?? "";
    changes.push({ path, status: STATUS_BY_LETTER[letter] ?? "modified" });
  }
  return changes;
}

async function listChanges({ worktreePath, recordedCommit }: { worktreePath: string; recordedCommit: string }): Promise<{ ok: true; changes: PatchChange[] } | { ok: false; reason: string }> {
  const tracked = await runGit({ cwd: worktreePath, args: ["diff", "--name-status", "-z", "--no-renames", "--no-ext-diff", recordedCommit] });
  if (!tracked.ok) {
    return { ok: false, reason: tracked.detail };
  }
  const untracked = await runGit({ cwd: worktreePath, args: ["ls-files", "-z", "--others", "--exclude-standard"] });
  if (!untracked.ok) {
    return { ok: false, reason: untracked.detail };
  }
  const merged = new Map<string, PatchChange>();
  for (const change of parseNameStatus({ output: tracked.stdout })) {
    merged.set(change.path, change);
  }
  for (const path of untracked.stdout.split("\0").filter((entry) => entry !== "")) {
    merged.set(path, { path, status: "untracked" });
  }
  const kept = [...merged.values()].filter((change) => !isExcludedPath({ path: change.path, exclusions: SOURCE_EXCLUSIONS }));
  return { ok: true, changes: kept.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) };
}

/**
 * Identity of a fix: every tracked change against the RECORDED commit (staged or not, committed or not) plus every new
 * untracked, non-ignored source file, each with its content hash. Same exclusions as the source fingerprint
 * (`.git`, `.sentra`, `node_modules`, `dist`). The executable bit is part of each file's identity.
 */
export async function computePatchFingerprint({ worktreePath, recordedCommit }: { worktreePath: string; recordedCommit: string }): Promise<PatchFingerprintResult> {
  const listed = await listChanges({ worktreePath, recordedCommit });
  if (!listed.ok) {
    return { ok: false, reason: `could not enumerate changes: ${listed.reason}` };
  }
  const head = await runGit({ cwd: worktreePath, args: ["rev-parse", "HEAD"] });
  if (!head.ok) {
    return { ok: false, reason: `could not read HEAD: ${head.detail}` };
  }
  const manifest: SourceManifest = {};
  for (const change of listed.changes) {
    const contentHash = change.status === "deleted" ? "deleted" : await hashFile({ repoPath: worktreePath, path: change.path });
    const mode = change.status === "deleted" ? "-" : await modeMarker({ worktreePath, path: change.path });
    manifest[change.path] = `${change.status}:${mode}:${contentHash}`;
  }
  const headSha = head.stdout.trim();
  return {
    ok: true,
    patch: {
      fingerprint: hashManifest({ manifest }),
      changedFiles: listed.changes.map((change) => change.path),
      changes: listed.changes,
      empty: listed.changes.length === 0,
      headSha,
      headMoved: headSha !== recordedCommit,
    },
  };
}

export type PatchDiffResult = { ok: true; diff: string } | { ok: false; reason: string };

/** Unified diff (binary-safe) of the same change set the fingerprint covers; untracked files appear as new files. */
export async function buildPatchDiff({ worktreePath, recordedCommit }: { worktreePath: string; recordedCommit: string }): Promise<PatchDiffResult> {
  const listed = await listChanges({ worktreePath, recordedCommit });
  if (!listed.ok) {
    return { ok: false, reason: listed.reason };
  }
  const parts: string[] = [];
  const trackedPaths = listed.changes.filter((change) => change.status !== "untracked").map((change) => change.path);
  if (trackedPaths.length > 0) {
    const tracked = await runGit({ cwd: worktreePath, args: ["diff", "--binary", "--no-ext-diff", "--no-renames", recordedCommit, "--", ...trackedPaths] });
    if (!tracked.ok) {
      return { ok: false, reason: tracked.detail };
    }
    parts.push(tracked.stdout);
  }
  for (const change of listed.changes.filter((candidate) => candidate.status === "untracked")) {
    // `git diff --no-index` exits 1 when the files differ, which is the expected case here.
    const added = await runGit({ cwd: worktreePath, args: ["diff", "--no-index", "--binary", "--", "/dev/null", change.path] });
    if (added.ok) {
      parts.push(added.stdout);
    } else if (added.exitCode === 1) {
      parts.push(added.stdout);
    } else {
      return { ok: false, reason: added.detail };
    }
  }
  return { ok: true, diff: parts.join("") };
}
