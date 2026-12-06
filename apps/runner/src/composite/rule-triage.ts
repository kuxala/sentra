import type { GoRuleTriage, PlanExecution, RunnerRequest, TriageResult, TriageRetryOutcome } from "@sentra/contracts";
import { VISUAL_CHECK_RAN_SIGNATURE } from "../visual/run-visual";

const FIRST_STEP_MISSING = /^FAIL: (?:setup|action) step 1 \([^)]*\): (?:exceeded the \d+ ms action deadline|.*(?:waiting for|no layout box|not found|no element))/;
const LOGIN_STEP = /\{\{account:|log ?in|sign ?in/i;
const DEADLINE = /exceeded the \d+ ms action deadline|Timeout \d+ms exceeded|navigation produced no response/;
const SLOW_PROFILE = /slow|3g|cpu/i;

export interface RuleTriageInput {
  runId: string;
  retry: TriageRetryOutcome;
  execution: PlanExecution;
  observed: string;
  screenshotPath: string | null;
}

type RuleOutcome = Exclude<GoRuleTriage["outcome"], "known">;

export type RuleTriageDecision =
  | { kind: "record"; outcome: RuleOutcome; rule: string; reason: string }
  | { kind: "unexplained" };

type TriageRecordRequest = Extract<RunnerRequest, { command: "triage record" }>;

interface RetiredRuleParams {
  observed: string;
  execution: PlanExecution;
}

interface RetiredRule {
  rule: string;
  reason: string;
}

function retiredRule({ observed, execution }: RetiredRuleParams): RetiredRule | null {
  if (SLOW_PROFILE.test(execution.profile.id) && DEADLINE.test(observed)) {
    return { rule: "slow-profile-timeout", reason: `navigation timeout under the ${execution.profile.id} profile, not a functional defect` };
  }
  const ambiguous = /ambiguous-target: [^;.]*/.exec(observed);
  if (ambiguous !== null) {
    return { rule: "ambiguous-target", reason: `${ambiguous[0]}; the step needs a unique role target` };
  }
  const failingStep = /^FAIL: (?:setup|action|check) step \d+ \(([^)]*)\)/.exec(observed)?.[1] ?? "";
  if (LOGIN_STEP.test(failingStep)) {
    return { rule: "login-failed", reason: `login-failed: the sign-in step did not complete (${failingStep})` };
  }
  if (FIRST_STEP_MISSING.test(observed)) {
    return { rule: "selector-not-found", reason: `selector-not-found on the first step (${failingStep}); the target does not exist as authored` };
  }
  return null;
}

/** A test error the rules explain from the first attempt alone: retrying it cannot change the outcome. */
export function preRetryRule(params: RetiredRuleParams): RetiredRule | null {
  return retiredRule(params);
}

/** The retry record of a failure classified without a retry. */
export function skippedRetry({ executionKey }: { executionKey: string }): TriageRetryOutcome {
  return { executionKey, attemptId: null, retryStatus: "FAIL", retrySignature: "retry skipped: rule-classified test error", verdict: "stable-fail" };
}

/** Classifies one retried failure by rule; anything a rule does not explain goes to the model triage agent. */
export function decideRuleTriage({ retry, execution, observed }: RuleTriageInput): RuleTriageDecision {
  if (retry.attemptId === null) {
    return { kind: "unexplained" };
  }
  if (retry.verdict === "flaky") {
    // A pass only counts if the retry ran the check that failed; a visual retry that skipped the geometry step proves nothing.
    if (execution.agent === "visual" && retry.retrySignature !== VISUAL_CHECK_RAN_SIGNATURE) {
      return { kind: "unexplained" };
    }
    return { kind: "record", outcome: "flaky", rule: "passed-on-retry", reason: "failed once, passed on the automatic retry" };
  }
  if (retry.verdict === "inconclusive") {
    return retry.retryStatus === "BLOCKED"
      ? { kind: "record", outcome: "inconclusive", rule: "retry-blocked", reason: `retry was blocked: ${retry.retrySignature ?? "no signature"}` }
      : { kind: "unexplained" };
  }
  const retired = retiredRule({ observed, execution });
  return retired === null ? { kind: "unexplained" } : { kind: "record", outcome: "retired", ...retired };
}

interface RecordRequestParams extends RuleTriageInput {
  outcome: RuleOutcome;
  reason: string;
}

/** The `triage record` request for a rule decision. */
export function ruleTriageRequest({ runId, retry, execution, observed, screenshotPath, outcome, reason }: RecordRequestParams): TriageRecordRequest {
  const base = {
    runId,
    executionKey: execution.executionKey,
    scenarioId: execution.scenarioId,
    engine: execution.engine,
    profile: { id: execution.profile.id, revision: execution.profile.revision, resolvedHash: execution.profile.resolvedHash },
    conditionEvidence: [],
    initialObservation: { observed: observed === "" ? "FAIL" : observed.slice(0, 2000), screenshotPath },
    reason,
  };
  const retryShape = { attemptId: retry.attemptId ?? "none", evidence: retry.retrySignature ?? retry.retryStatus, screenshotPath: null };
  const result: TriageResult =
    outcome === "flaky"
      ? { ...base, outcome, retry: { ...retryShape, status: "pass" }, defectSignature: null }
      : outcome === "inconclusive"
        ? { ...base, outcome, retry: { ...retryShape, status: "blocked" }, defectSignature: null }
        : { ...base, outcome, retry: { ...retryShape, status: "fail" }, defectSignature: null };
  return { command: "triage record", runId, result };
}
