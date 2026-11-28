import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CapacityBudgets, CapacityResult, CapacityTier, Machine, ProfileRef, TierMeasurement } from "@sentra/contracts";
import {
  admitNextTier,
  assembleCapacity,
  assembleTiers,
  computeCapacityFingerprint,
  createUncalibratedCapacity,
  effectiveSlotsFor,
  evaluateTier,
  planTierSlots,
} from "./capacity";

const budgets: CapacityBudgets = {
  maxPeakRssSumMiB: 6144,
  maxMeanCpuPercent: 600,
  stageDeadlineMs: 120_000,
  actionTimeoutMs: 10_000,
  maxSwapGrowthMiB: 256,
  admissionRssHeadroom: 0.9,
};

const machine: Machine = {
  os: "darwin",
  osVersion: "25.0.0",
  arch: "arm64",
  cpuModel: "test cpu",
  logicalCpus: 8,
  memoryBytes: 16 * 1024 ** 3,
  node: "v24.0.0",
  playwright: "1.65.1",
  engine: "chromium",
  engineVersion: "159.0.0.0",
  launchMode: "headless-shell",
};

const profileMix: ProfileRef[] = [{ id: "desktop-baseline", revision: 1, resolvedHash: "h1" }];
const NOW = new Date("2026-11-28T10:00:00.000Z");

function measurement(overrides: Partial<TierMeasurement> & { slots: number }): TierMeasurement {
  const { slots, ...rest } = overrides;
  return {
    mix: ["desktop-baseline"],
    wallMs: 2000,
    executions: slots,
    passed: slots,
    failed: 0,
    timeouts: 0,
    peakProcesses: slots + 3,
    peakContexts: slots,
    peakPages: slots,
    idleRssMiB: 300,
    peakRssSumMiB: 400 + slots * 100,
    cpuSecondsTotal: 2,
    meanCpuPercent: 50,
    peakIntervalCpuPercent: 80,
    execMsP50: 1000,
    execMsMax: 1500,
    throughputPerSecond: slots / 2,
    swapUsedMiBBefore: 100,
    swapUsedMiBAfter: 100,
    sampleCount: 6,
    ...rest,
  };
}

function validatedTier(slots: number, overrides: Partial<TierMeasurement> = {}): CapacityTier {
  return { status: "validated", slots, measured: measurement({ slots, ...overrides }) };
}

function capacityWith({ tiers, requestedCeiling, requestedBrowserSlots }: { tiers: CapacityTier[]; requestedCeiling: number; requestedBrowserSlots: number }): CapacityResult {
  return assembleCapacity({
    runId: "run-1",
    requestedCeiling,
    requestedBrowserSlots,
    tiers,
    machine,
    profileMix,
    workload: { id: "w", hash: "wh", description: "d", fixtureId: "fx", perExecutionSteps: 4 },
    topology: { browserProcesses: 1, contextsPerBrowser: 20, pagesPerContext: 1 },
    budgets,
    unsupportedTelemetry: [],
    now: NOW,
  });
}

describe("effectiveSlotsFor", () => {
  it("stays at one slot when nothing was measured, whatever was requested", () => {
    const capacity = createUncalibratedCapacity({ runId: "run-1", requestedCeiling: 50, machine, profileMix, now: NOW });
    const fingerprint = computeCapacityFingerprint({ machine, profileMix, workloadHash: "none" });
    assert.equal(effectiveSlotsFor({ capacity, currentFingerprint: fingerprint, requestedSlots: 50 }), 1);
  });

  it("requested 50 is not measured 50: the highest validated tier caps it", () => {
    const capacity = capacityWith({ tiers: [validatedTier(1), validatedTier(2), validatedTier(5), { status: "untested", slots: 50, reason: "projected over budget" }], requestedCeiling: 50, requestedBrowserSlots: 50 });
    const current = computeCapacityFingerprint({ machine, profileMix, workloadHash: "wh" });
    assert.equal(capacity.validatedSlots, 5);
    assert.equal(capacity.effectiveSlots, 5);
    assert.equal(effectiveSlotsFor({ capacity, currentFingerprint: current, requestedSlots: 50 }), 5);
    assert.equal(effectiveSlotsFor({ capacity, currentFingerprint: current, requestedSlots: 3 }), 3);
  });

  it("a fingerprint mismatch cannot reuse a higher capacity", () => {
    const capacity = capacityWith({ tiers: [validatedTier(1), validatedTier(2), validatedTier(5)], requestedCeiling: 5, requestedBrowserSlots: 5 });
    const otherMachine: Machine = { ...machine, memoryBytes: machine.memoryBytes / 2 };
    const changedEngine: Machine = { ...machine, engineVersion: "160.0.0.0" };
    const changedMix: ProfileRef[] = [{ id: "desktop-baseline", revision: 2, resolvedHash: "h2" }];
    for (const currentFingerprint of [
      computeCapacityFingerprint({ machine: otherMachine, profileMix, workloadHash: "wh" }),
      computeCapacityFingerprint({ machine: changedEngine, profileMix, workloadHash: "wh" }),
      computeCapacityFingerprint({ machine, profileMix: changedMix, workloadHash: "wh" }),
      computeCapacityFingerprint({ machine, profileMix, workloadHash: "another-workload" }),
    ]) {
      assert.equal(effectiveSlotsFor({ capacity, currentFingerprint, requestedSlots: 5 }), 1);
    }
  });

  it("recomputes from tiers instead of trusting a stored effective value", () => {
    const capacity = capacityWith({ tiers: [validatedTier(1), validatedTier(2)], requestedCeiling: 2, requestedBrowserSlots: 2 });
    const tampered: CapacityResult = { ...capacity, effectiveSlots: 50, validatedSlots: 50 };
    const current = computeCapacityFingerprint({ machine, profileMix, workloadHash: "wh" });
    assert.equal(effectiveSlotsFor({ capacity: tampered, currentFingerprint: current, requestedSlots: 50 }), 2);
  });
});

describe("evaluateTier", () => {
  it("validates a clean measurement inside the budgets", () => {
    assert.equal(evaluateTier({ measured: measurement({ slots: 5 }), slots: 5, budgets }).status, "validated");
  });

  it("missing telemetry never validates", () => {
    for (const missing of [{ peakRssSumMiB: null }, { meanCpuPercent: null }, { sampleCount: 1 }]) {
      assert.equal(evaluateTier({ measured: measurement({ slots: 2, ...missing }), slots: 2, budgets }).status, "failed");
    }
  });

  it("requesting a tier is not observing it", () => {
    assert.equal(evaluateTier({ measured: measurement({ slots: 10, peakContexts: 6 }), slots: 10, budgets }).status, "failed");
  });

  it("fails on errors, timeouts, memory, CPU and swap growth", () => {
    const cases: Array<Partial<TierMeasurement>> = [
      { failed: 1, passed: 1 },
      { timeouts: 1 },
      { peakRssSumMiB: budgets.maxPeakRssSumMiB + 1 },
      { meanCpuPercent: budgets.maxMeanCpuPercent + 1 },
      { swapUsedMiBBefore: 0, swapUsedMiBAfter: budgets.maxSwapGrowthMiB + 1 },
    ];
    for (const overrides of cases) {
      assert.equal(evaluateTier({ measured: measurement({ slots: 2, ...overrides }), slots: 2, budgets }).status, "failed");
    }
  });
});

describe("admitNextTier (P0 admission rule)", () => {
  it("refuses 50 when the projection from tiers 10 and 20 passes the headroom, without extrapolating", () => {
    const decision = admitNextTier({
      validated: [
        { slots: 10, measured: measurement({ slots: 10, peakRssSumMiB: 1443 }) },
        { slots: 20, measured: measurement({ slots: 20, peakRssSumMiB: 2542 }) },
      ],
      nextSlots: 50,
      budgets,
    });
    assert.equal(decision.admit, false);
  });

  it("runs the next tier when the projection fits, and when there is nothing to project from", () => {
    assert.deepEqual(admitNextTier({ validated: [], nextSlots: 1, budgets }), { admit: true });
    assert.deepEqual(
      admitNextTier({
        validated: [
          { slots: 1, measured: measurement({ slots: 1, peakRssSumMiB: 471 }) },
          { slots: 2, measured: measurement({ slots: 2, peakRssSumMiB: 565 }) },
        ],
        nextSlots: 5,
        budgets,
      }),
      { admit: true },
    );
  });
});

describe("tier planning and assembly", () => {
  it("ramps 1, 2, 5, 10, 20, 50 up to the ceiling and includes a non-standard ceiling", () => {
    assert.deepEqual(planTierSlots({ requestedCeiling: 50 }), [1, 2, 5, 10, 20, 50]);
    assert.deepEqual(planTierSlots({ requestedCeiling: 3 }), [1, 2, 3]);
    assert.deepEqual(planTierSlots({ requestedCeiling: 1 }), [1]);
    assert.deepEqual(planTierSlots({ requestedCeiling: 500 }), [1, 2, 5, 10, 20, 50]);
  });

  it("marks tiers after a stop untested with the reason", () => {
    const tiers = assembleTiers({ planned: [1, 2, 5], measuredTiers: [validatedTier(1)], stoppedReason: "tier 2 failed" });
    assert.deepEqual(
      tiers.map((tier) => tier.status),
      ["validated", "untested", "untested"],
    );
    assert.equal(tiers[2]?.status === "untested" ? tiers[2].reason : null, "tier 2 failed");
  });

  it("assembleCapacity caps effective slots by the run's own requested slots", () => {
    const capacity = capacityWith({ tiers: [validatedTier(1), validatedTier(2), validatedTier(5)], requestedCeiling: 5, requestedBrowserSlots: 2 });
    assert.equal(capacity.validatedSlots, 5);
    assert.equal(capacity.effectiveSlots, 2);
  });
});
