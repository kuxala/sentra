import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { lockFileOf } from "./run-folder";
import { readProcessIdentity } from "./process-identity";
import type { ProcessIdentity } from "./process-identity";

/** The daemon process that owns a run. Identity is PID plus start time. */
export interface LockOwner {
  identity: string;
  pid: number;
  startedAt: string;
}

/** `.sentra/run.lock`: one per repository, scoped by the canonical repo path. Runner-internal. */
export interface LockRecord {
  runId: string;
  repoPath: string;
  owner: LockOwner;
  acquiredAt: string;
  heartbeatAt: string;
}

export type LockVerdict =
  | { status: "active"; heartbeatAgeMs: number }
  /** Owner alive and heartbeating recently enough that nobody else may touch the run. */
  | { status: "silent-owner"; heartbeatAgeMs: number }
  | { status: "stale"; reason: "owner-dead" | "pid-reused" | "abandoned-by-live-owner" };

export type AcquireLockResult =
  | { kind: "acquired"; record: LockRecord }
  | { kind: "held"; record: LockRecord | null };

export interface AcquireLockParams {
  repoPath: string;
  runId: string;
  owner: LockOwner;
  now: Date;
}

export interface JudgeLockParams {
  record: LockRecord;
  now: Date;
  /** Identity reader, injectable so tests need no real processes. */
  readIdentity?: (params: { pid: number }) => ProcessIdentity | null;
  /** True when this very daemon currently runs `record.runId`. */
  ownedByThisDaemon: boolean;
  silentAfterMs?: number;
}

/** A live owner that has not heartbeated for this long is reported but never overridden. */
export const LOCK_HEARTBEAT_INTERVAL_MS = 5_000;
export const LOCK_SILENT_AFTER_MS = 60_000;

export function ownerFromIdentity({ identity }: { identity: ProcessIdentity }): LockOwner {
  return { identity: `${identity.pid}@${identity.startedAt}`, pid: identity.pid, startedAt: identity.startedAt };
}

export function currentOwner(): LockOwner {
  const identity = readProcessIdentity({ pid: process.pid });
  if (identity === null) {
    throw new Error("cannot read this process's start time from ps; refusing to own a run");
  }
  return ownerFromIdentity({ identity });
}

export function parseLockRecord({ value }: { value: unknown }): LockRecord | null {
  if (value === null || typeof value !== "object") {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  const owner = candidate.owner as Record<string, unknown> | null | undefined;
  if (
    typeof candidate.runId !== "string" ||
    typeof candidate.repoPath !== "string" ||
    typeof candidate.acquiredAt !== "string" ||
    typeof candidate.heartbeatAt !== "string" ||
    owner === null ||
    owner === undefined ||
    typeof owner.identity !== "string" ||
    typeof owner.pid !== "number" ||
    typeof owner.startedAt !== "string"
  ) {
    return null;
  }
  return {
    runId: candidate.runId,
    repoPath: candidate.repoPath,
    acquiredAt: candidate.acquiredAt,
    heartbeatAt: candidate.heartbeatAt,
    owner: { identity: owner.identity, pid: owner.pid, startedAt: owner.startedAt },
  };
}

export function readLock({ repoPath }: { repoPath: string }): LockRecord | null {
  try {
    return parseLockRecord({ value: JSON.parse(readFileSync(lockFileOf({ repoPath }), "utf8")) });
  } catch {
    return null;
  }
}

function lockExists({ repoPath }: { repoPath: string }): boolean {
  try {
    readFileSync(lockFileOf({ repoPath }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Atomic exclusive acquisition: the full record is written to a private file and hard-linked to the lock
 * path. `link` fails with EEXIST when a lock exists, so two inits can never both win and a reader never
 * sees a partial record.
 */
export function tryAcquireLock({ repoPath, runId, owner, now }: AcquireLockParams): AcquireLockResult {
  const lockPath = lockFileOf({ repoPath });
  mkdirSync(dirname(lockPath), { recursive: true });
  const record: LockRecord = {
    runId,
    repoPath,
    owner,
    acquiredAt: now.toISOString(),
    heartbeatAt: now.toISOString(),
  };
  const privatePath = `${lockPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(privatePath, `${JSON.stringify(record, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  try {
    linkSync(privatePath, lockPath);
    return { kind: "acquired", record };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return { kind: "held", record: readLock({ repoPath }) };
    }
    throw error;
  } finally {
    rmSync(privatePath, { force: true });
  }
}

/**
 * Decides whether a held lock belongs to a living run. The PID alone proves nothing (PIDs are reused), so
 * the start time must match too. A live, matching owner that this daemon is not actually running is
 * abandoned; a live owner elsewhere is active, however old its heartbeat is.
 */
export function judgeLock({
  record,
  now,
  readIdentity = readProcessIdentity,
  ownedByThisDaemon,
  silentAfterMs = LOCK_SILENT_AFTER_MS,
}: JudgeLockParams): LockVerdict {
  const identity = readIdentity({ pid: record.owner.pid });
  if (identity === null) {
    return { status: "stale", reason: "owner-dead" };
  }
  if (identity.startedAt !== record.owner.startedAt) {
    return { status: "stale", reason: "pid-reused" };
  }
  if (record.owner.pid === process.pid && !ownedByThisDaemon) {
    return { status: "stale", reason: "abandoned-by-live-owner" };
  }
  const heartbeatAgeMs = Math.max(0, now.getTime() - Date.parse(record.heartbeatAt));
  return heartbeatAgeMs > silentAfterMs
    ? { status: "silent-owner", heartbeatAgeMs }
    : { status: "active", heartbeatAgeMs };
}

function sameOwner({ left, right }: { left: LockOwner; right: LockOwner }): boolean {
  return left.pid === right.pid && left.startedAt === right.startedAt;
}

/** Refreshes the heartbeat. Does nothing (returns false) when the lock is no longer this run's. */
export function heartbeatLock({
  repoPath,
  runId,
  owner,
  now,
}: {
  repoPath: string;
  runId: string;
  owner: LockOwner;
  now: Date;
}): boolean {
  const current = readLock({ repoPath });
  if (current === null || current.runId !== runId || !sameOwner({ left: current.owner, right: owner })) {
    return false;
  }
  const lockPath = lockFileOf({ repoPath });
  const temporary = `${lockPath}.${process.pid}.hb.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ ...current, heartbeatAt: now.toISOString() }, null, 2)}\n`, "utf8");
  renameSync(temporary, lockPath);
  return true;
}

/** Removes the lock only when it still names this run and owner. */
export function releaseLock({ repoPath, runId, owner }: { repoPath: string; runId: string; owner: LockOwner }): boolean {
  const current = readLock({ repoPath });
  if (current === null || current.runId !== runId || !sameOwner({ left: current.owner, right: owner })) {
    return false;
  }
  try {
    unlinkSync(lockFileOf({ repoPath }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes a lock judged stale. The record is re-read first: a lock replaced since the verdict (a new run
 * started in between) is left alone.
 */
export function breakStaleLock({ repoPath, judged }: { repoPath: string; judged: LockRecord }): boolean {
  const current = readLock({ repoPath });
  if (current === null) {
    return !lockExists({ repoPath });
  }
  if (current.runId !== judged.runId || !sameOwner({ left: current.owner, right: judged.owner })) {
    return false;
  }
  try {
    unlinkSync(lockFileOf({ repoPath }));
    return true;
  } catch {
    return false;
  }
}
