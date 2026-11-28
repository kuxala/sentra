import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LOCKED_RUN_LIMITS, resolveRunLimits, RunLimitsController } from "./limits";

const START = 1_000_000;

function controllerAt({ clock, overrides }: { clock: { now: number }; overrides?: Parameters<typeof resolveRunLimits>[0]["overrides"] }): RunLimitsController {
  return new RunLimitsController({ limits: resolveRunLimits({ overrides }), startedAtMs: START, now: () => clock.now });
}

describe("resolveRunLimits", () => {
  it("returns the locked defaults when nothing is overridden", () => {
    assert.deepEqual(resolveRunLimits({ overrides: undefined }), LOCKED_RUN_LIMITS);
  });

  it("lets fixture configuration lower a limit", () => {
    assert.equal(resolveRunLimits({ overrides: { executionBudgetMs: 5_000 } }).executionBudgetMs, 5_000);
  });

  it("refuses to expand a production budget", () => {
    assert.throws(() => resolveRunLimits({ overrides: { executionBudgetMs: LOCKED_RUN_LIMITS.executionBudgetMs + 1 } }));
    assert.throws(() => resolveRunLimits({ overrides: { maxModelTestingRoles: 4 } }));
  });
});

describe("RunLimitsController", () => {
  it("admits work before the deadline", () => {
    const clock = { now: START + 1000 };
    const controller = controllerAt({ clock });
    assert.deepEqual(controller.admitWork(), { admitted: true });
    assert.equal(controller.window(), "executing");
    assert.equal(controller.signal.aborted, false);
  });

  it("refuses new work after expiry and exposes the cleanup grace", () => {
    const clock = { now: START };
    const controller = controllerAt({ clock, overrides: { executionBudgetMs: 10_000, cleanupGraceMs: 4_000 } });
    clock.now = START + 10_000;
    const admission = controller.admitWork();
    assert.equal(admission.admitted, false);
    assert.equal(admission.admitted === false ? admission.kind : null, "deadline");
    assert.equal(controller.signal.aborted, true);
    assert.equal(controller.window(), "cleanup-grace");
    assert.equal(controller.cleanupDeadlineMs(), START + 14_000);
    assert.equal(controller.admitReportingWork(), true);
    clock.now = START + 14_000;
    assert.equal(controller.window(), "closed");
    assert.equal(controller.admitReportingWork(), false);
  });

  it("keeps the first cause when stop and deadline both happen", () => {
    const clock = { now: START + 100 };
    const controller = controllerAt({ clock, overrides: { executionBudgetMs: 10_000 } });
    controller.requestStop({ kind: "stop", reason: "developer typed stop" });
    clock.now = START + 20_000;
    assert.deepEqual(controller.currentStop(), { kind: "stop", reason: "developer typed stop" });
    assert.equal(controller.cleanupDeadlineMs(), START + 100 + LOCKED_RUN_LIMITS.cleanupGraceMs);
  });

  it("starts the cleanup grace at the deadline, not at the late moment it was noticed", () => {
    const clock = { now: START };
    const controller = controllerAt({ clock, overrides: { executionBudgetMs: 10_000, cleanupGraceMs: 4_000 } });
    clock.now = START + 12_000;
    controller.expireIfDue();
    assert.equal(controller.cleanupDeadlineMs(), START + 14_000);
  });
});
