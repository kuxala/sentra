import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ReproResultSchema, StepLogEntrySchema, VerifyResultSchema } from "@sentra/contracts";
import type { ReproResult, VerifyResult } from "@sentra/contracts";
import { listBuiltInProfiles } from "../browser/profiles";
import { attemptEvidenceIssues, contentHash, VerificationGate } from "./baseline";
import { frozenEvidenceIssues, reproPairIssues, verificationIssues } from "./verify";

interface AttemptFixtureParams { bugId?: string; target: "worktree-before" | "worktree-after"; index: number; present: boolean }
function attempt({ bugId = "SN-1", target, index, present }: AttemptFixtureParams): ReproResult {
  return ReproResultSchema.parse({ bugId, target, baseUrl: target === "worktree-before" ? "http://127.0.0.1:6001" : "http://127.0.0.1:6002", exitCode: present ? 1 : 0, outcome: present ? "bug-present" : "bug-absent", durationMs: 5, outputTail: "", attemptId: `${bugId}-${target}-${index}`, reproHash: `hash-${bugId}`, engine: "chromium", profile: { id: "desktop-baseline", revision: 1, resolvedHash: "profile-hash" }, faultSelectors: [], firedConditions: [], fixture: null, defectSignature: `defect-${bugId}`, expectedObservation: "correct total", completionMarker: { status: "valid", observation: { result: present ? "defect-present" : "expected-behavior", defectSignature: `defect-${bugId}`, expectedObservation: "correct total", measuredActual: { total: present ? 20 : 18 }, expectationCheck: { matched: !present, detail: "measured total" }, defectCheck: { matched: present, detail: "measured defect" } } }, setupState: "ready", executionErrorReason: null });
}
function result(): VerifyResult {
  return { bugId: "SN-1", worktreePath: "/fixture/.sentra/worktrees/run/fix-SN-1", patchFingerprint: "patch", changedFiles: ["src/Cart.tsx"],
    reproBefore: { status: "recorded", attempts: [1, 2].map((index) => attempt({ target: "worktree-before", index, present: true })) },
    reproAfter: { status: "recorded", attempts: [1, 2].map((index) => attempt({ target: "worktree-after", index, present: false })) },
    otherRepros: { requiredBugIds: ["SN-2"], results: [{ bugId: "SN-2", before: [1, 2].map((index) => attempt({ bugId: "SN-2", target: "worktree-before", index, present: true })), after: [1, 2].map((index) => attempt({ bugId: "SN-2", target: "worktree-after", index, present: true })) }] },
    impactedScenarios: [{ executionKey: "FN-CART-DB", selectionReason: "Bug's own execution", ownScenario: true, baselineStatus: "FAIL", patchedStatus: "PASS", baselineDefectSignature: "defect-SN-1", patchedDefectSignature: null }, { executionKey: "VS-CATP-ML", selectionReason: "Full scoped fallback: shared CSS", ownScenario: false, baselineStatus: "PASS", patchedStatus: "PASS", baselineDefectSignature: null, patchedDefectSignature: null }], incompleteReasons: [], state: { status: "awaiting-scenarios", baselinePort: 6001, patchedPort: 6002 } };
}

describe("verification required checks", () => {
  it("accepts complete valid comparison checks while the artifact remains pending until finalization", () => {
    const value = result();
    assert.deepEqual(verificationIssues(value), []);
    assert.equal(VerifyResultSchema.parse(value).state.status, "awaiting-scenarios");
    assert.equal(VerifyResultSchema.parse({ ...value, state: { status: "verified" } }).state.status, "verified");
  });
  it("rejects equal script errors in another bug's repro", () => {
    const value = result();
    for (const check of value.otherRepros.results) for (const entry of [...check.before, ...check.after]) { entry.outcome = "script-error"; entry.exitCode = 22; entry.executionErrorReason = "script failed"; }
    assert.ok(verificationIssues(value).some((issue) => issue.includes("invalid, blocked or error")));
  });
  it("rejects missing, blocked and skipped required scenario results", () => {
    for (const status of [null, "BLOCKED", "SKIPPED"] as const) {
      const value = result();
      const scenario = value.impactedScenarios[1];
      if (scenario === undefined) throw new Error("Missing scenario");
      scenario.patchedStatus = status;
      assert.ok(verificationIssues(value).some((issue) => issue.includes("VS-CATP-ML")));
    }
    const value = result();
    value.otherRepros.results = [];
    assert.ok(verificationIssues(value).some((issue) => issue.includes("missing or duplicate")));
  });
  it("rejects unstable repros and changed engine/profile/hash/expected observation", () => {
    const before = [1, 2].map((index) => attempt({ target: "worktree-before", index, present: true }));
    const after = [1, 2].map((index) => attempt({ target: "worktree-after", index, present: false }));
    const second = before[1];
    if (second === undefined) throw new Error("Missing attempt");
    second.reproHash = "changed";
    assert.ok(reproPairIssues({ before, after, bugId: "SN-1", own: true }).some((issue) => issue.includes("unstable")));
    second.reproHash = before[0]?.reproHash ?? "missing";
    second.engine = "firefox";
    assert.ok(reproPairIssues({ before, after, bugId: "SN-1", own: true }).length > 0);
  });
  it("detects modified or deleted screenshot bytes and changed step records", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sentra-evidence-"));
    try {
      const path = join(directory, "evidence.bin");
      await writeFile(path, "original bytes");
      const screenshotHashes = new Map([[path, contentHash("original bytes")]]);
      const entry = StepLogEntrySchema.parse({ runId: "run", sessionId: "session", agent: "runner", engine: "chromium", profile: { id: "desktop-baseline", revision: 1, resolvedHash: "hash" }, scenarioId: null, executionKey: null, conditions: [], conditionEventIds: [], errors: [], scenarioKey: null, purpose: "verify", attemptId: "attempt", targetInstance: "worktree-before", currentUrl: "http://localhost:6001/cart", transportUrl: "http://localhost:6001/cart", navigationSucceeded: true, stepIndex: 0, timestamp: "2026-11-28T12:00:00.000Z", actionKind: "open", instruction: "Open cart", viewport: { width: 1440, height: 900 }, clickPoint: null, modelLabel: null, expectationMet: null, screenshot: { status: "captured", path }, durationMs: 1, inputTokens: null, outputTokens: null, costUsd: null, inRepro: true, errorText: null });
      const stepHashes = new Map([["session:0", contentHash(JSON.stringify(entry))]]);
      assert.deepEqual(await frozenEvidenceIssues({ stepHashes, screenshotHashes, steps: [entry] }), []);
      await writeFile(path, "changed bytes");
      assert.ok((await frozenEvidenceIssues({ stepHashes, screenshotHashes, steps: [entry] })).some((issue) => issue.includes("screenshot changed")));
      await rm(path);
      const changed = { ...entry, instruction: "Different action" };
      const issues = await frozenEvidenceIssues({ stepHashes, screenshotHashes, steps: [changed] });
      assert.ok(issues.some((issue) => issue.includes("step evidence changed")));
      assert.ok(issues.some((issue) => issue.includes("screenshot changed/missing")));
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it("rejects finalizing when a patch fingerprint changed", () => {
    const value = result();
    value.incompleteReasons = ["Patch/HEAD changed while verification was running"];
    assert.equal(VerifyResultSchema.safeParse({ ...value, state: { status: "verified" } }).success, false);
  });
  it("rejects known baseline failures whose defect signature changes", () => {
    const value = result();
    const scenario = value.impactedScenarios[1];
    if (scenario === undefined) throw new Error("Missing scenario");
    scenario.baselineStatus = "FAIL"; scenario.patchedStatus = "FAIL";
    scenario.baselineDefectSignature = "original"; scenario.patchedDefectSignature = "new";
    assert.ok(verificationIssues(value).some((issue) => issue.includes("regressed")));
  });
  it("requires an own scenario and independent attempts", () => {
    const value = result();
    value.impactedScenarios = value.impactedScenarios.filter((entry) => !entry.ownScenario);
    assert.ok(verificationIssues(value).some((issue) => issue.includes("own scenarios")));
    const first = attempt({ target: "worktree-before", index: 1, present: true });
    assert.ok(reproPairIssues({ before: [first, first], after: [], bugId: "SN-1", own: true }).some((issue) => issue.includes("independent")));
  });
  it("keeps baseline exclusive per run and verifies bugs concurrently up to the limit", () => {
    const gate = new VerificationGate();
    assert.equal(gate.tryAcquireVerify({ runId: "r", bugId: "SN-1", limit: 2 }).acquired, true);
    assert.equal(gate.acquireBaseline("r"), false);
    assert.equal(gate.tryAcquireVerify({ runId: "r", bugId: "SN-1", limit: 2 }).acquired, false);
    assert.equal(gate.tryAcquireVerify({ runId: "r", bugId: "SN-2", limit: 2 }).acquired, true);
    assert.equal(gate.tryAcquireVerify({ runId: "r", bugId: "SN-3", limit: 2 }).acquired, false);
    gate.releaseVerify({ runId: "r", bugId: "SN-1" });
    gate.releaseVerify({ runId: "r", bugId: "SN-2" });
    assert.equal(gate.acquireBaseline("r"), true);
    assert.equal(gate.tryAcquireVerify({ runId: "r", bugId: "SN-1", limit: 2 }).acquired, false);
  });
  it("rejects missing fired conditions under an adverse frozen profile", () => {
    const profile = listBuiltInProfiles().find((entry) => entry.id === "slow-connection");
    if (profile === undefined) throw new Error("Missing slow profile");
    const value = attempt({ target: "worktree-before", index: 1, present: true });
    value.profile = { id: profile.id, revision: profile.revision, resolvedHash: profile.resolvedHash };
    const execution = { executionKey: "FN-CART-SC", scenarioId: "FN-CART", engine: profile.engine, profile, agent: "functional", flow: "Cart", setup: [], actions: [{ kind: "open", path: "/cart", instruction: "Open" }], checks: [], timings: { actionTimeoutMs: 1000, executionTimeoutMs: 10000 }, triggers: [], expectedResult: { recovery: "recovers" }, routeIds: ["cart"], fixture: { required: false }, support: { status: "supported" } } as const;
    const issues = attemptEvidenceIssues({ attempt: value, execution: { ...execution, setup: [], actions: [...execution.actions], checks: [], triggers: [], routeIds: ["cart"] }, bugId: "SN-1", reproHash: value.reproHash, target: "worktree-before", signature: "defect-SN-1" });
    assert.ok(issues.some((issue) => issue.includes("network-throttle")));
  });
});
