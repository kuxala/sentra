import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Point, Viewport } from "@sentra/contracts";
import type { GroundingRequest, GroundingResult } from "@sentra/local-vision";
import type { GroundingFunction, HealingPage } from "./vision-heal";
import { HEALING_BUDGETS, HEALING_MODEL_LABEL, healClick } from "./vision-heal";

/** No real model: every test injects the grounding answer and the page probe. */

const VIEWPORT: Viewport = { width: 1_280, height: 720 };
const TARGET = { by: "selector", value: '[data-testid="add-to-cart"]' } as const;
const AVAILABLE = { url: "http://127.0.0.1:18080", unavailableReason: null } as const;

interface FakePageParams {
  /** False = the point lands on empty background. */
  interactive?: boolean;
}

function fakePage({ interactive = true }: FakePageParams = {}): HealingPage {
  return {
    captureScreenshot: async (): Promise<Uint8Array> => new Uint8Array([137, 80, 78, 71]),
    hitsInteractiveElement: async ({ point }: { point: Point }): Promise<boolean> => interactive && point.x > 0,
  };
}

function found({ point, viewport = VIEWPORT }: { point: Point; viewport?: Viewport }): GroundingResult {
  return { kind: "found", point, rawPoint: { x: 500, y: 500 }, durationMs: 12, modelLabel: "test-model" };
}

interface GroundingSpy {
  ground: GroundingFunction;
  calls: GroundingRequest[];
}

function groundingReturning(result: GroundingResult): GroundingSpy {
  const calls: GroundingRequest[] = [];
  return {
    calls,
    ground: async (request: GroundingRequest): Promise<GroundingResult> => {
      calls.push(request);
      return result;
    },
  };
}

describe("vision healing", () => {
  it("heals a point inside an interactive element and clicks there", async () => {
    const spy = groundingReturning(found({ point: { x: 640, y: 360 } }));
    const healed = await healClick({
      page: fakePage(),
      target: TARGET,
      trigger: "click-failed",
      vision: AVAILABLE,
      viewport: VIEWPORT,
      healedStepsInRun: 0,
      ground: spy.ground,
    });
    assert.equal(healed.healing.outcome, "healed");
    assert.deepEqual(healed.clickPoint, { x: 640, y: 360 });
    assert.deepEqual(healed.healing.clickPoint, { x: 640, y: 360 });
    assert.equal(healed.healing.trigger, "click-failed");
    assert.equal(healed.healing.originalTarget, "add-to-cart");
    assert.equal(healed.healing.instruction, "add to cart button");
    assert.equal(healed.healing.durationMs, 12);
    assert.equal(spy.calls.length, 1);
    assert.deepEqual(spy.calls[0]?.viewport, VIEWPORT);
    assert.equal(spy.calls[0]?.baseUrl, AVAILABLE.url);
  });

  it("treats a point on empty background as not-found", async () => {
    const spy = groundingReturning(found({ point: { x: 640, y: 360 } }));
    const healed = await healClick({
      page: fakePage({ interactive: false }),
      target: TARGET,
      trigger: "click-failed",
      vision: AVAILABLE,
      viewport: VIEWPORT,
      healedStepsInRun: 0,
      ground: spy.ground,
    });
    assert.equal(healed.healing.outcome, "not-found");
    assert.equal(healed.clickPoint, null);
    assert.equal(healed.healing.clickPoint, null);
    assert.match(healed.healing.note ?? "", /no interactive element/);
  });

  it("treats a point outside the viewport as not-found", async () => {
    const viewport: Viewport = { width: 100, height: 100 };
    const spy = groundingReturning(found({ point: { x: 150, y: 5 }, viewport }));
    const healed = await healClick({
      page: fakePage(),
      target: TARGET,
      trigger: "click-failed",
      vision: AVAILABLE,
      viewport,
      healedStepsInRun: 0,
      ground: spy.ground,
    });
    assert.equal(healed.healing.outcome, "not-found");
    assert.equal(healed.clickPoint, null);
    assert.match(healed.healing.note ?? "", /outside the 100x100 viewport/);
  });

  it("records unavailable when the model cannot be asked", async () => {
    const spy = groundingReturning({ kind: "unavailable", reason: "timeout", durationMs: 60_000, modelLabel: "test-model" });
    const healed = await healClick({
      page: fakePage(),
      target: TARGET,
      trigger: "click-failed",
      vision: AVAILABLE,
      viewport: VIEWPORT,
      healedStepsInRun: 0,
      ground: spy.ground,
    });
    assert.equal(healed.healing.outcome, "unavailable");
    assert.equal(healed.clickPoint, null);
    assert.equal(healed.healing.note, "timeout");
    assert.equal(healed.healing.instruction, "add to cart button");
  });

  it("records skipped when AI is off and never asks the model", async () => {
    const spy = groundingReturning(found({ point: { x: 1, y: 1 } }));
    const healed = await healClick({
      page: fakePage(),
      target: TARGET,
      trigger: "click-failed",
      vision: { url: null, unavailableReason: "off" },
      viewport: VIEWPORT,
      healedStepsInRun: 0,
      ground: spy.ground,
    });
    assert.equal(healed.healing.outcome, "skipped");
    assert.equal(healed.healing.instruction, "");
    assert.match(healed.healing.note ?? "", /AI is off/);
    assert.equal(healed.clickPoint, null);
    assert.equal(spy.calls.length, 0);
  });

  it("treats a missing reason as not-installed", async () => {
    const spy = groundingReturning(found({ point: { x: 1, y: 1 } }));
    const healed = await healClick({
      page: fakePage(),
      target: TARGET,
      trigger: "click-on",
      vision: { url: null, unavailableReason: null },
      viewport: VIEWPORT,
      healedStepsInRun: 0,
      ground: spy.ground,
    });
    assert.equal(healed.healing.outcome, "unavailable");
    assert.match(healed.healing.note ?? "", /treated as not-installed/);
    assert.equal(healed.clickPoint, null);
    assert.equal(spy.calls.length, 0);
  });

  it("records skipped once the per-run cap is reached and does not call the model", async () => {
    const spy = groundingReturning(found({ point: { x: 1, y: 1 } }));
    const healed = await healClick({
      page: fakePage(),
      target: TARGET,
      trigger: "click-on",
      vision: AVAILABLE,
      viewport: VIEWPORT,
      healedStepsInRun: HEALING_BUDGETS.maxHealedStepsPerRun,
      ground: spy.ground,
    });
    assert.equal(healed.healing.outcome, "skipped");
    assert.match(healed.healing.note ?? "", /cap of 20 steps per run/);
    assert.equal(healed.clickPoint, null);
    assert.equal(spy.calls.length, 0);
  });

  it("builds the instruction from the step's own target only", async () => {
    const spy = groundingReturning(found({ point: { x: 10, y: 10 } }));
    const healed = await healClick({
      page: fakePage(),
      target: { by: "described", value: "the green Place order button" },
      trigger: "click-on",
      vision: AVAILABLE,
      viewport: VIEWPORT,
      healedStepsInRun: 0,
      ground: spy.ground,
    });
    assert.equal(healed.healing.instruction, "the green Place order button");
    assert.equal(healed.healing.originalTarget, "the green Place order button");
    assert.equal(spy.calls[0]?.instruction, "the green Place order button");
    assert.equal(spy.calls[0]?.modelLabel, HEALING_MODEL_LABEL);
  });
});
