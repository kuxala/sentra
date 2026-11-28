import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import type { StepLogEntry } from "@sentra/contracts";
import { appendStepLogEntry, readStepLog } from "./step-log";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

function logPath(): string {
  const folder = mkdtempSync(join(tmpdir(), "step-log-"));
  folders.push(folder);
  return join(folder, "nested", "steps.jsonl");
}

function entryFor({ stepIndex, overrides }: { stepIndex: number; overrides?: Partial<StepLogEntry> }): StepLogEntry {
  return {
    runId: "2026-11-28-demo",
    sessionId: "S-1",
    agent: "functional",
    engine: "chromium",
    profile: { id: "desktop-baseline", revision: 1, resolvedHash: "abc" },
    scenarioId: "FN-01",
    executionKey: "FN-01-DB",
    conditions: [],
    conditionEventIds: [],
    errors: [],
    scenarioKey: "FN-01-DB",
    purpose: "test",
    attemptId: "FN-01-DB-a1",
    targetInstance: "dev",
    currentUrl: "http://127.0.0.1:5000/",
    transportUrl: "http://127.0.0.1:5000/",
    navigationSucceeded: true,
    stepIndex,
    timestamp: "2026-11-28T10:00:00.000Z",
    actionKind: "click",
    instruction: "Click it",
    viewport: { width: 1440, height: 900 },
    clickPoint: null,
    modelLabel: null,
    expectationMet: null,
    screenshot: { status: "captured", path: "/tmp/x.png" },
    durationMs: 12,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    inRepro: false,
    errorText: null,
    ...overrides,
  };
}

describe("step log", () => {
  it("appends one parseable line per entry and creates the file and folder", async () => {
    const path = logPath();
    await appendStepLogEntry({ path, entry: entryFor({ stepIndex: 0 }) });
    await appendStepLogEntry({ path, entry: entryFor({ stepIndex: 1 }) });
    const lines = readFileSync(path, "utf8").trim().split("\n");
    assert.equal(lines.length, 2);
    const entries = await readStepLog({ path });
    assert.deepEqual(entries.map((entry) => entry.stepIndex), [0, 1]);
  });

  it("keeps cost and tokens null when the caller passed none", async () => {
    const path = logPath();
    await appendStepLogEntry({ path, entry: entryFor({ stepIndex: 0 }) });
    const [entry] = await readStepLog({ path });
    assert.equal(entry?.costUsd, null);
    assert.equal(entry?.inputTokens, null);
    assert.equal(entry?.outputTokens, null);
  });

  it("parallel appends never interleave or lose a line", async () => {
    const path = logPath();
    await Promise.all(Array.from({ length: 40 }, (_, index) => appendStepLogEntry({ path, entry: entryFor({ stepIndex: index }) })));
    const entries = await readStepLog({ path });
    assert.equal(entries.length, 40);
    assert.equal(new Set(entries.map((entry) => entry.stepIndex)).size, 40);
  });

  it("records a capture failure with a reason and no path", async () => {
    const path = logPath();
    await appendStepLogEntry({
      path,
      entry: entryFor({ stepIndex: 0, overrides: { screenshot: { status: "failed", reason: "disk full" }, errorText: "screenshot capture failed: disk full" } }),
    });
    const [entry] = await readStepLog({ path });
    assert.deepEqual(entry?.screenshot, { status: "failed", reason: "disk full" });
  });

  it("refuses an entry that breaks the contract and writes nothing", async () => {
    const path = logPath();
    await assert.rejects(appendStepLogEntry({ path, entry: entryFor({ stepIndex: 0, overrides: { scenarioKey: "FN-01-DB", executionKey: null } }) }));
    assert.deepEqual(await readStepLog({ path }), []);
  });

  it("a missing file reads as an empty log", async () => {
    assert.deepEqual(await readStepLog({ path: logPath() }), []);
  });
});
