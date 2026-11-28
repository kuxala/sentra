import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { breakStaleLock, heartbeatLock, judgeLock, readLock, releaseLock, tryAcquireLock } from "./lock";
import type { LockOwner, LockRecord } from "./lock";
import type { ProcessIdentity } from "./process-identity";

const NOW = new Date("2026-11-28T10:00:00.000Z");
const ownerA: LockOwner = { identity: "4242@2026-11-28T09:00:00.000Z", pid: 4242, startedAt: "2026-11-28T09:00:00.000Z" };
const ownerB: LockOwner = { identity: "5151@2026-11-28T09:30:00.000Z", pid: 5151, startedAt: "2026-11-28T09:30:00.000Z" };

let repoPath = "";

beforeEach(() => {
  repoPath = mkdtempSync(join(os.tmpdir(), "sentra-lock-"));
});

afterEach(() => {
  rmSync(repoPath, { recursive: true, force: true });
});

function identityOf({ startedAt }: { startedAt: string }): (params: { pid: number }) => ProcessIdentity {
  return ({ pid }) => ({ pid, startedAt, processGroupId: pid });
}

describe("tryAcquireLock", () => {
  it("refuses a second lock and returns the holder", () => {
    const first = tryAcquireLock({ repoPath, runId: "run-1", owner: ownerA, now: NOW });
    const second = tryAcquireLock({ repoPath, runId: "run-2", owner: ownerB, now: NOW });
    assert.equal(first.kind, "acquired");
    assert.equal(second.kind, "held");
    assert.equal(second.kind === "held" ? second.record?.runId : null, "run-1");
    assert.equal(readLock({ repoPath })?.owner.pid, ownerA.pid);
  });

  it("leaves no temporary files behind", () => {
    tryAcquireLock({ repoPath, runId: "run-1", owner: ownerA, now: NOW });
    tryAcquireLock({ repoPath, runId: "run-2", owner: ownerB, now: NOW });
    assert.deepEqual(readdirSync(join(repoPath, ".sentra")), ["run.lock"]);
  });
});

describe("judgeLock", () => {
  const record = (owner: LockOwner, heartbeatAt = NOW.toISOString()): LockRecord => ({
    runId: "run-1",
    repoPath,
    owner,
    acquiredAt: NOW.toISOString(),
    heartbeatAt,
  });

  it("is stale when the owner process is gone", () => {
    const verdict = judgeLock({ record: record(ownerA), now: NOW, readIdentity: () => null, ownedByThisDaemon: false });
    assert.deepEqual(verdict, { status: "stale", reason: "owner-dead" });
  });

  it("is stale when the PID now belongs to a different process (start time differs)", () => {
    const verdict = judgeLock({
      record: record(ownerA),
      now: NOW,
      readIdentity: identityOf({ startedAt: "2026-11-28T09:59:00.000Z" }),
      ownedByThisDaemon: false,
    });
    assert.deepEqual(verdict, { status: "stale", reason: "pid-reused" });
  });

  it("is active for a live owner with a matching start time and fresh heartbeat", () => {
    const verdict = judgeLock({ record: record(ownerA), now: NOW, readIdentity: identityOf({ startedAt: ownerA.startedAt }), ownedByThisDaemon: false });
    assert.equal(verdict.status, "active");
  });

  it("never overrides a live owner with an old heartbeat", () => {
    const old = new Date(NOW.getTime() - 10 * 60_000).toISOString();
    const verdict = judgeLock({ record: record(ownerA, old), now: NOW, readIdentity: identityOf({ startedAt: ownerA.startedAt }), ownedByThisDaemon: false });
    assert.equal(verdict.status, "silent-owner");
  });

  it("is abandoned when this very process owns the lock but is not running that run", () => {
    const self: LockOwner = { identity: `${process.pid}@x`, pid: process.pid, startedAt: ownerA.startedAt };
    const abandoned = judgeLock({ record: record(self), now: NOW, readIdentity: identityOf({ startedAt: ownerA.startedAt }), ownedByThisDaemon: false });
    const running = judgeLock({ record: record(self), now: NOW, readIdentity: identityOf({ startedAt: ownerA.startedAt }), ownedByThisDaemon: true });
    assert.deepEqual(abandoned, { status: "stale", reason: "abandoned-by-live-owner" });
    assert.equal(running.status, "active");
  });
});

describe("heartbeat, release and breaking", () => {
  it("only the owner refreshes or releases", () => {
    tryAcquireLock({ repoPath, runId: "run-1", owner: ownerA, now: NOW });
    const later = new Date(NOW.getTime() + 5000);
    assert.equal(heartbeatLock({ repoPath, runId: "run-1", owner: ownerB, now: later }), false);
    assert.equal(heartbeatLock({ repoPath, runId: "run-1", owner: ownerA, now: later }), true);
    assert.equal(readLock({ repoPath })?.heartbeatAt, later.toISOString());
    assert.equal(releaseLock({ repoPath, runId: "run-1", owner: ownerB }), false);
    assert.equal(releaseLock({ repoPath, runId: "run-1", owner: ownerA }), true);
    assert.equal(readLock({ repoPath }), null);
  });

  it("does not break a lock that was replaced after the verdict", () => {
    tryAcquireLock({ repoPath, runId: "run-1", owner: ownerA, now: NOW });
    const judged = readLock({ repoPath });
    assert.ok(judged);
    releaseLock({ repoPath, runId: "run-1", owner: ownerA });
    tryAcquireLock({ repoPath, runId: "run-2", owner: ownerB, now: NOW });
    assert.equal(breakStaleLock({ repoPath, judged }), false);
    assert.equal(readLock({ repoPath })?.runId, "run-2");
  });

  it("treats a corrupt lock file as unreadable, not as free", () => {
    tryAcquireLock({ repoPath, runId: "run-1", owner: ownerA, now: NOW });
    writeFileSync(join(repoPath, ".sentra", "run.lock"), "{not json", "utf8");
    assert.equal(readLock({ repoPath }), null);
    const again = tryAcquireLock({ repoPath, runId: "run-2", owner: ownerB, now: NOW });
    assert.equal(again.kind, "held");
    assert.equal(readFileSync(join(repoPath, ".sentra", "run.lock"), "utf8"), "{not json");
  });
});
