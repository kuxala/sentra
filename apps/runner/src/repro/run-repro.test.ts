import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import type { ReproObservation, ReproResult } from "@sentra/contracts";
import { decideOutcome } from "./decide-outcome";
import type { ChildEnd, ChildReport, EnvironmentEvidence } from "./decide-outcome";
import { hashReproModule, reviewReproModule } from "./module-review";
import { ReproAttemptState, verdictFor } from "./run-repro";

const SIGNATURE = "coupon total subtracts 10 cents instead of 10 percent";

const CLEAN: EnvironmentEvidence = {
  infrastructureError: null,
  policyDenials: [],
  navigationRefused: null,
  failedAction: null,
  unshapedPageEventIds: [],
  unfiredInjections: [],
  uncoveredSelectors: [],
};

function observation({ result }: { result: "expected-behavior" | "defect-present" }): ReproObservation {
  const defect = result === "defect-present";
  return {
    result,
    defectSignature: SIGNATURE,
    expectedObservation: "total is $18.44",
    measuredActual: { cartTotal: defect ? "$20.39" : "$18.44" },
    expectationCheck: { matched: !defect, detail: "compared to $18.44" },
    defectCheck: { matched: defect, detail: "compared to $20.39" },
  };
}

function exited({ exitCode }: { exitCode: number }): ChildEnd {
  return { kind: "exited", exitCode, signal: null };
}

function decide({ end, report, steps = 3, evidence = CLEAN }: { end: ChildEnd; report: ChildReport; steps?: number; evidence?: EnvironmentEvidence }) {
  return decideOutcome({ end, report, stepsExecuted: steps, expectedSignature: SIGNATURE, evidence });
}

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("decideOutcome", () => {
  it("maps a valid defect observation with exit 1 to bug-present", () => {
    const decision = decide({ end: exited({ exitCode: 1 }), report: { kind: "complete", observation: observation({ result: "defect-present" }) } });
    assert.equal(decision.outcome, "bug-present");
    assert.equal(decision.exitCode, 1);
    assert.equal(decision.setupState, "ready");
  });

  it("maps a valid expected-behavior observation with exit 0 to bug-absent", () => {
    const decision = decide({ end: exited({ exitCode: 0 }), report: { kind: "complete", observation: observation({ result: "expected-behavior" }) } });
    assert.equal(decision.outcome, "bug-absent");
    assert.equal(decision.exitCode, 0);
  });

  it("treats exit 1 without a completion marker as a script error, never bug-present", () => {
    const decision = decide({ end: exited({ exitCode: 1 }), report: { kind: "none" } });
    assert.equal(decision.outcome, "script-error");
    assert.equal(decision.marker.status, "missing");
  });

  it("treats a thrown assertion as a script error", () => {
    const decision = decide({ end: exited({ exitCode: 22 }), report: { kind: "module-error", message: "module threw: expected $18.44" } });
    assert.equal(decision.outcome, "script-error");
  });

  it("rejects an observation that fails the contract (both checks matched)", () => {
    const broken = { ...observation({ result: "defect-present" }), expectationCheck: { matched: true, detail: "x" } };
    const decision = decide({ end: exited({ exitCode: 1 }), report: { kind: "complete", observation: broken } });
    assert.equal(decision.outcome, "script-error");
    assert.equal(decision.marker.status, "invalid");
  });

  it("rejects an exit code that disagrees with the observation", () => {
    const decision = decide({ end: exited({ exitCode: 0 }), report: { kind: "complete", observation: observation({ result: "defect-present" }) } });
    assert.equal(decision.outcome, "script-error");
  });

  it("rejects a different defect signature", () => {
    const other = { ...observation({ result: "defect-present" }), defectSignature: "something else" };
    const decision = decide({ end: exited({ exitCode: 1 }), report: { kind: "complete", observation: other } });
    assert.equal(decision.outcome, "script-error");
  });

  it("rejects an observation without any browser step or measured value", () => {
    const noSteps = decide({ end: exited({ exitCode: 1 }), report: { kind: "complete", observation: observation({ result: "defect-present" }) }, steps: 0 });
    assert.equal(noSteps.outcome, "script-error");
    const empty = { ...observation({ result: "defect-present" }), measuredActual: {} };
    const noMeasure = decide({ end: exited({ exitCode: 1 }), report: { kind: "complete", observation: empty } });
    assert.equal(noMeasure.outcome, "script-error");
  });

  it("maps timeout and signals to script-error and cancellation to blocked", () => {
    assert.equal(decide({ end: { kind: "timeout", timeoutMs: 60000 }, report: { kind: "none" } }).outcome, "script-error");
    assert.equal(decide({ end: { kind: "exited", exitCode: null, signal: "SIGTERM" }, report: { kind: "none" } }).outcome, "script-error");
    assert.equal(decide({ end: { kind: "cancelled", reason: "stop" }, report: { kind: "none" } }).outcome, "blocked");
  });

  it("maps unsupported setup to blocked", () => {
    const unsupported: ReproObservation = { ...observation({ result: "defect-present" }), result: "unsupported", measuredActual: {}, expectationCheck: { matched: false, detail: "n/a" }, defectCheck: { matched: false, detail: "n/a" }, reason: "needs a seeded cart" };
    const decision = decide({ end: exited({ exitCode: 20 }), report: { kind: "complete", observation: unsupported } });
    assert.equal(decision.outcome, "blocked");
    assert.equal(decision.setupState, "unsupported");
  });

  it("blocks a valid observation when an injected condition or fault selector never fired, or policy denied a request", () => {
    const report: ChildReport = { kind: "complete", observation: observation({ result: "defect-present" }) };
    const uncovered = decide({ end: exited({ exitCode: 1 }), report, evidence: { ...CLEAN, uncoveredSelectors: [{ method: "GET", relativePath: "/api/items", occurrence: 1 }] } });
    assert.equal(uncovered.outcome, "blocked");
    const unfired = decide({ end: exited({ exitCode: 1 }), report, evidence: { ...CLEAN, unfiredInjections: ["api-http-error rule-1"] } });
    assert.equal(unfired.outcome, "blocked");
    const denied = decide({ end: exited({ exitCode: 1 }), report, evidence: { ...CLEAN, policyDenials: ["GET http://example.invalid/ (off-origin)"] } });
    assert.equal(denied.outcome, "blocked");
  });
});

describe("reviewReproModule", () => {
  it("accepts a module that only uses the context", () => {
    const review = reviewReproModule({ source: "export async function reproduce(ctx) {\n  await ctx.open({ path: '/x' });\n}\n" });
    assert.equal(review.status, "accepted");
  });

  it("rejects playwright, imports, process access and a missing entry point", () => {
    for (const source of [
      "import { chromium } from 'playwright';\nexport async function reproduce() {}",
      "export async function reproduce() { await import('node:fs'); }",
      "export async function reproduce() { process.exit(1); }",
      "export async function reproduce() { await fetch('http://x'); }",
      "export const nothing = 1;",
    ]) {
      assert.equal(reviewReproModule({ source }).status, "rejected", source);
    }
  });

  it("hashes bytes, so any edit changes the hash", () => {
    const first = hashReproModule({ bytes: Buffer.from("a") });
    assert.notEqual(first, hashReproModule({ bytes: Buffer.from("b") }));
    assert.equal(first, hashReproModule({ bytes: Buffer.from("a") }));
  });
});

function result({ outcome, hash = "h1", signature = SIGNATURE }: { outcome: ReproResult["outcome"]; hash?: string; signature?: string }): ReproResult {
  return { outcome, reproHash: hash, defectSignature: signature } as ReproResult;
}

describe("verdictFor", () => {
  it("reproduced only for two bug-present results with one hash and signature", () => {
    assert.equal(verdictFor({ attempts: [result({ outcome: "bug-present" }), result({ outcome: "bug-present" })] }), "reproduced");
    assert.equal(verdictFor({ attempts: [result({ outcome: "bug-present" }), result({ outcome: "bug-present", hash: "h2" })] }), "inconclusive");
    assert.equal(verdictFor({ attempts: [result({ outcome: "bug-present" }), result({ outcome: "bug-present", signature: "other" })] }), "inconclusive");
  });

  it("a 1/0 pair is unstable; an execution error is inconclusive, not flaky", () => {
    assert.equal(verdictFor({ attempts: [result({ outcome: "bug-present" }), result({ outcome: "bug-absent" })] }), "unstable");
    assert.equal(verdictFor({ attempts: [result({ outcome: "bug-present" }), result({ outcome: "script-error" })] }), "inconclusive");
    assert.equal(verdictFor({ attempts: [result({ outcome: "bug-absent" }), result({ outcome: "bug-absent" })] }), "inconclusive");
    assert.equal(verdictFor({ attempts: [result({ outcome: "blocked" })] }), "inconclusive");
  });
});

describe("ReproAttemptState", () => {
  it("continues attempt numbers from results.jsonl and per target", async () => {
    const folder = mkdtempSync(join(tmpdir(), "repro-attempts-"));
    folders.push(folder);
    const resultsPath = join(folder, "results.jsonl");
    writeFileSync(resultsPath, `${JSON.stringify({ attemptId: "SN-1-dev-a1" })}\n${JSON.stringify({ attemptId: "SN-1-dev-a2" })}\nnot json\n`);
    const state = new ReproAttemptState();
    assert.equal(await state.next({ resultsPath, bugId: "SN-1", target: "dev" }), "SN-1-dev-a3");
    assert.equal(await state.next({ resultsPath, bugId: "SN-1", target: "dev" }), "SN-1-dev-a4");
    assert.equal(await state.next({ resultsPath, bugId: "SN-1", target: "worktree-before" }), "SN-1-before-a1");
  });
});
