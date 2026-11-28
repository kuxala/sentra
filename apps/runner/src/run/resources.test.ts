import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { OwnedProcess } from "@sentra/contracts";
import type { LockOwner } from "./lock";
import type { ProcessIdentity } from "./process-identity";
import { cleanupOwnedResources, hasOutstandingResources, ResourceJournal } from "./resources";
import type { ProcessControl, WorktreeRemover } from "./resources";

const NOW = new Date("2026-11-28T10:00:00.000Z");
const owner: LockOwner = { identity: "100@2026-11-28T09:00:00.000Z", pid: 100, startedAt: "2026-11-28T09:00:00.000Z" };
const STARTED = "2026-11-28T09:30:00.000Z";

interface FakeSignal {
  pid: number;
  group: boolean;
  signal: NodeJS.Signals;
}

/** In-memory process table. `diesOn` names the signal that makes a process exit (SIGKILL always does). */
class FakeProcesses implements ProcessControl {
  readonly signals: FakeSignal[] = [];
  private readonly alive = new Map<number, { startedAt: string; processGroupId: number; diesOn: NodeJS.Signals }>();
  private readonly orphanGroups = new Set<number>();

  spawn({ pid, startedAt = STARTED, diesOn = "SIGTERM" }: { pid: number; startedAt?: string; diesOn?: NodeJS.Signals }): void {
    this.alive.set(pid, { startedAt, processGroupId: pid, diesOn });
  }

  leaveOrphanGroup({ processGroupId }: { processGroupId: number }): void {
    this.orphanGroups.add(processGroupId);
  }

  isAlive({ pid }: { pid: number }): boolean {
    return this.alive.has(pid);
  }

  readIdentity({ pid }: { pid: number }): ProcessIdentity | null {
    const entry = this.alive.get(pid);
    return entry === undefined ? null : { pid, startedAt: entry.startedAt, processGroupId: entry.processGroupId };
  }

  signal({ pid, group, signal }: FakeSignal): boolean {
    this.signals.push({ pid, group, signal });
    const entry = this.alive.get(pid);
    if (entry === undefined) {
      return false;
    }
    if (signal === "SIGKILL" || signal === entry.diesOn) {
      this.alive.delete(pid);
    }
    return true;
  }

  groupAlive({ processGroupId }: { processGroupId: number }): boolean {
    return this.orphanGroups.has(processGroupId);
  }

  sleep(): Promise<void> {
    return Promise.resolve();
  }
}

function ownedProcess({ id, pid, startedAt = STARTED }: { id: string; pid: number; startedAt?: string }): OwnedProcess {
  return { id, pid, processGroupId: pid, startedAt, kind: "app", command: "node server.mjs" };
}

let directory = "";

beforeEach(() => {
  directory = mkdtempSync(join(os.tmpdir(), "sentra-resources-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function newJournal(): ResourceJournal {
  return ResourceJournal.create({ path: join(directory, "resources.json"), runId: "run-1", repoPath: join(directory, "repo"), owner, now: () => NOW });
}

const instantTimers = { terminateGraceMs: 0, pollMs: 1 };

describe("cleanupOwnedResources", () => {
  it("stops an owned process, drops it from the journal and is idempotent when interrupted and repeated", async () => {
    const journal = newJournal();
    const processes = new FakeProcesses();
    processes.spawn({ pid: 500 });
    journal.addProcess({ process: ownedProcess({ id: "app-1", pid: 500 }) });

    const first = await cleanupOwnedResources({ journal, control: processes, now: () => NOW, ...instantTimers });
    assert.deepEqual(first.cleaned, ["app-1"]);
    assert.equal(processes.isAlive({ pid: 500 }), false);

    // Cleanup ran again after a crash: nothing left to signal.
    const signalsAfterFirst = processes.signals.length;
    const reloaded = ResourceJournal.load({ path: join(directory, "resources.json"), now: () => NOW });
    const second = await cleanupOwnedResources({ journal: reloaded, control: processes, now: () => NOW, ...instantTimers });
    assert.deepEqual(second.cleaned, []);
    assert.equal(processes.signals.length, signalsAfterFirst);
    assert.equal(hasOutstandingResources({ resources: reloaded.snapshot() }), false);
  });

  it("never touches a process whose PID was reused by something else", async () => {
    const journal = newJournal();
    const processes = new FakeProcesses();
    processes.spawn({ pid: 500, startedAt: "2026-11-28T09:59:00.000Z" });
    journal.addProcess({ process: ownedProcess({ id: "app-1", pid: 500 }) });

    const report = await cleanupOwnedResources({ journal, control: processes, now: () => NOW, ...instantTimers });
    assert.deepEqual(report.reusedPidsUntouched, ["app-1"]);
    assert.equal(processes.signals.length, 0);
    assert.equal(processes.isAlive({ pid: 500 }), true);
    assert.equal(journal.snapshot().processes.length, 0);
  });

  it("leaves a developer-owned process alone because it is never in the journal", async () => {
    const journal = newJournal();
    const processes = new FakeProcesses();
    processes.spawn({ pid: 700 }); // the developer's dev server
    processes.spawn({ pid: 500 }); // started by the run
    journal.addProcess({ process: ownedProcess({ id: "app-1", pid: 500 }) });

    await cleanupOwnedResources({ journal, control: processes, now: () => NOW, ...instantTimers });
    assert.equal(processes.isAlive({ pid: 700 }), true);
    assert.deepEqual(
      processes.signals.map((entry) => entry.pid),
      [500],
    );
  });

  it("escalates to SIGKILL when SIGTERM is ignored and retains a process that survives both", async () => {
    const journal = newJournal();
    const processes = new FakeProcesses();
    processes.spawn({ pid: 500, diesOn: "SIGKILL" });
    journal.addProcess({ process: ownedProcess({ id: "app-1", pid: 500 }) });
    const report = await cleanupOwnedResources({ journal, control: processes, now: () => NOW, ...instantTimers });
    assert.deepEqual(
      processes.signals.map((entry) => entry.signal),
      ["SIGTERM", "SIGKILL"],
    );
    assert.deepEqual(report.cleaned, ["app-1"]);
  });

  it("retains, and reports, a group that outlived its leader because identity cannot be proven", async () => {
    const journal = newJournal();
    const processes = new FakeProcesses();
    processes.leaveOrphanGroup({ processGroupId: 500 });
    journal.addProcess({ process: ownedProcess({ id: "app-1", pid: 500 }) });
    const report = await cleanupOwnedResources({ journal, control: processes, now: () => NOW, ...instantTimers });
    assert.equal(report.retained.length, 1);
    assert.equal(processes.signals.length, 0);
    assert.equal(journal.snapshot().processes.length, 1);
  });

  it("keeps fix worktrees, removes owned baseline worktrees, and marks leftover contexts and controls closed", async () => {
    const journal = newJournal();
    const removed: string[] = [];
    const worktrees: WorktreeRemover = {
      remove: async ({ path }) => {
        removed.push(path);
        return { removed: true };
      },
    };
    journal.worktreeAdded({ entry: { path: "/r/.sentra/wt-fix", bugId: "SN-1", kind: "fix", createdAt: NOW.toISOString(), retained: true, dependencyLinks: [] } });
    journal.worktreeAdded({ entry: { path: "/r/.sentra/wt-base", bugId: "SN-1", kind: "baseline-disposable", createdAt: NOW.toISOString(), retained: false, dependencyLinks: [] } });
    journal.contextOpened({ entry: { id: "ctx-1", engine: "chromium", processId: null, attemptId: "a1", pageCount: 1, openedAt: NOW.toISOString(), closedAt: null } });
    journal.conditionControlCreated({ entry: { id: "a1-network", kind: "network", attemptId: "a1", createdAt: NOW.toISOString(), resetAt: null } });

    const report = await cleanupOwnedResources({ journal, control: new FakeProcesses(), worktrees, now: () => NOW, ...instantTimers });
    assert.deepEqual(report.retainedWorktrees, ["/r/.sentra/wt-fix"]);
    assert.deepEqual(removed, ["/r/.sentra/wt-base"]);
    const snapshot = journal.snapshot();
    assert.equal(snapshot.contexts.every((entry) => entry.closedAt !== null), true);
    assert.equal(snapshot.conditionControls.every((entry) => entry.resetAt !== null), true);
    assert.equal(hasOutstandingResources({ resources: snapshot }), false);
  });
});
