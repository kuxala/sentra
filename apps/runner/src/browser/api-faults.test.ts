import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BrowserContext } from "playwright";
import type { ApiRule } from "@sentra/contracts";
import { ApiFaultController, FixtureRequiredError, matchesRequest } from "./api-faults";
import { ConditionEventRecorder } from "./condition-events";
import { TriggerHub } from "./triggers";

const match = { method: "GET", relativePath: "/api/orders", occurrence: 2 } as const;
const rule: ApiRule = {
  id: "orders-503",
  match,
  trigger: { kind: "after-step", stepIndex: 1 },
  fixtureOnly: true,
  fault: { kind: "http-error", status: 503, body: null },
};

describe("matchesRequest", () => {
  it("matches method and exact path, ignoring the query string", () => {
    assert.equal(matchesRequest({ match, method: "GET", url: "http://127.0.0.1:1/api/orders?page=1" }), true);
  });

  it("does not match another method, path or a path prefix", () => {
    assert.equal(matchesRequest({ match, method: "POST", url: "http://127.0.0.1:1/api/orders" }), false);
    assert.equal(matchesRequest({ match, method: "GET", url: "http://127.0.0.1:1/api/orders/7" }), false);
    assert.equal(matchesRequest({ match, method: "GET", url: "http://127.0.0.1:1/api/order" }), false);
  });
});

describe("ApiFaultController.install", () => {
  it("refuses fault rules without a declared fixture", async () => {
    const recorder = new ConditionEventRecorder({ executionKey: "FN-01-SF", attemptId: "a1", profileHash: "h" });
    await assert.rejects(
      ApiFaultController.install({
        context: {} as unknown as BrowserContext,
        rules: [rule],
        fixture: { declared: false },
        recorder,
        triggers: new TriggerHub(),
      }),
      FixtureRequiredError,
    );
    assert.equal(recorder.list().length, 0);
  });
});

describe("TriggerHub", () => {
  it("arms an after-step trigger only once the step has completed", () => {
    const hub = new TriggerHub();
    let armed = false;
    hub.onTrigger({ trigger: { kind: "after-step", stepIndex: 1 }, callback: () => (armed = true) });
    hub.stepCompleted(0);
    assert.equal(armed, false);
    hub.stepCompleted(1);
    assert.equal(armed, true);
  });

  it("fires a request trigger on the exact occurrence", () => {
    const hub = new TriggerHub();
    let fired = 0;
    hub.onTrigger({ trigger: { kind: "request", match }, callback: () => (fired += 1) });
    hub.requestObserved({ method: "GET", relativePath: "/api/orders" });
    assert.equal(fired, 0);
    hub.requestObserved({ method: "POST", relativePath: "/api/orders" });
    assert.equal(fired, 0);
    hub.requestObserved({ method: "GET", relativePath: "/api/orders" });
    hub.requestObserved({ method: "GET", relativePath: "/api/orders" });
    assert.equal(fired, 1);
  });
});

describe("ConditionEventRecorder", () => {
  it("keeps the profile hash and records fired and restored times in order", () => {
    const recorder = new ConditionEventRecorder({ executionKey: "FN-01-SF", attemptId: "a1", profileHash: "h" });
    const id = recorder.schedule({
      condition: "api-http-error",
      trigger: rule.trigger,
      measurements: [],
      origin: "expected-injection",
    });
    recorder.markFired(id, { requestMatch: match });
    recorder.markRestored(id);
    const [event] = recorder.list();
    assert.ok(event);
    assert.equal(event.profileHash, "h");
    assert.equal(event.cleanup, "restored");
    assert.ok(event.firedAt !== null && event.restoredAt !== null);
    assert.deepEqual(event.requestMatch, match);
  });

  it("records an unshaped page as an unexpected error, never an injection", () => {
    const recorder = new ConditionEventRecorder({ executionKey: "FN-01-SC", attemptId: "a1", profileHash: "h" });
    recorder.recordInstant({
      condition: "unshaped-page",
      trigger: { kind: "after-step", stepIndex: 2 },
      measurements: [],
      origin: "unexpected-error",
      cleanup: "not-required",
    });
    assert.equal(recorder.list()[0]?.origin, "unexpected-error");
  });
});
