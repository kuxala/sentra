import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { ScenarioRunState } from "./scenario-run";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("scenario run state", () => {
  it("attempt ids are unique per execution key and increase", async () => {
    const folder = mkdtempSync(join(tmpdir(), "scenario-state-"));
    folders.push(folder);
    const state = new ScenarioRunState();
    const stepsPath = join(folder, "steps.jsonl");
    const first = await state.nextAttemptId({ runId: "r", executionKey: "FN-01-DB", stepsPath });
    const second = await state.nextAttemptId({ runId: "r", executionKey: "FN-01-DB", stepsPath });
    const other = await state.nextAttemptId({ runId: "r", executionKey: "FN-01-SC", stepsPath });
    assert.deepEqual([first, second, other], ["FN-01-DB-a1", "FN-01-DB-a2", "FN-01-SC-a1"]);
  });

  it("tracks finished baseline executions per run", () => {
    const state = new ScenarioRunState();
    state.markBaselineDone({ runId: "r", executionKey: "FN-01-DB" });
    assert.ok(state.baselineDone({ runId: "r" }).has("FN-01-DB"));
    assert.equal(state.baselineDone({ runId: "other" }).size, 0);
  });
});
