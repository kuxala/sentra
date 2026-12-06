import type { FindingStatus, RunnerRequest, RunnerResponse, TriageRetryOutcome, TriageRetryVerdict } from "@sentra/contracts";
import { loadSummary } from "../counting/load-summary";
import type { RunLocator } from "../counting/load-summary";
import type { RunManager } from "../run/run-manager";
import { appendGateSpan } from "../run/run-folder";
import { readStepLog } from "../run/step-log";
import { listedVisualIssues, VISUAL_CHECK_RAN_SIGNATURE } from "../visual/run-visual";
import type { CommandHandler } from "./registry";

type ScenarioRunRequest = Extract<RunnerRequest, { command: "scenario run" }>;
type VisualCheckRequest = Extract<RunnerRequest, { command: "visual check" }>;

export interface TriageRetryDeps {
  runs: Pick<RunManager, "activeRunView"> & RunLocator;
  /**
   * Dispatches through the registry, so retries share attempt numbering and the slot scheduler with every other scenario run.
   * Visual (VS-) executions go through `visual check`: `scenario run` would replay only their open step and skip the geometry check.
   */
  scenarioRun: (request: ScenarioRunRequest | VisualCheckRequest) => Promise<RunnerResponse>;
}

/** One retried execution, whichever command ran it. */
interface RetryRun {
  executionKey: string;
  attemptId: string | null;
  status: FindingStatus;
  /** The retry's failure text; compared with the initial failure. */
  observed: string;
  /** True when the retry fails the same way as the initial `observed`. */
  sameFailureAs: (initialObserved: string) => boolean;
}

interface VerdictParams {
  retryStatus: TriageRetryOutcome["retryStatus"];
  sameFailure: boolean;
}

/** `findings.md` cells escape pipes and fold lines, so both sides are compared with those differences removed. */
function signatureOf({ observed }: { observed: string }): string {
  return observed.replace(/[\s|\\]+/g, " ").trim();
}

/** Same engine, profile, setup, triggers and seed: a pass is flaky; the same failure is stable; anything else is not decidable. */
function verdictFor({ retryStatus, sameFailure }: VerdictParams): TriageRetryVerdict {
  if (retryStatus === "PASS") {
    return "flaky";
  }
  if (retryStatus === "FAIL" && sameFailure) {
    return "stable-fail";
  }
  return "inconclusive";
}

/** One registry call of the retry batch and the keys it covers. */
interface RetryDispatch {
  kind: "scenario" | "visual";
  keys: string[];
  running: Promise<RunnerResponse>;
}

interface DeadlineParams {
  dispatches: RetryDispatch[];
  deadlineMs: number | undefined;
}

/**
 * Each dispatch's response, or null for a dispatch the deadline passed first (it keeps running and is ignored). Dispatches
 * settle independently, so one slow visual retry does not discard the retries that finished in time.
 */
async function settleByDeadline({ dispatches, deadlineMs }: DeadlineParams): Promise<(RunnerResponse | null)[]> {
  if (deadlineMs === undefined) {
    return Promise.all(dispatches.map((dispatch) => dispatch.running));
  }
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deadlineMs);
  });
  try {
    return await Promise.all(dispatches.map((dispatch) => Promise.race([dispatch.running, expired])));
  } finally {
    clearTimeout(timer);
  }
}

interface StartedAttemptsParams {
  stepsPath: string;
  keys: string[];
  startedAt: string;
}

/** The attempt a still-running visual retry started (its steps are already logged), so the deadline outcome can be triage-recorded. */
async function startedAttempts({ stepsPath, keys, startedAt }: StartedAttemptsParams): Promise<Map<string, string>> {
  const attempts = new Map<string, string>();
  const entries = await readStepLog({ path: stepsPath }).catch(() => []);
  for (const entry of entries) {
    if (entry.executionKey !== null && keys.includes(entry.executionKey) && entry.purpose === "test" && entry.targetInstance === "dev" && !entry.inRepro && entry.timestamp >= startedAt) {
      attempts.set(entry.executionKey, entry.attemptId);
    }
  }
  return attempts;
}

/** A visual retry fails the same way when every issue it lists (the Observed cell lists the first few) is in the initial text. */
function sameVisualFailure({ listed }: { listed: string[] }): (initialObserved: string) => boolean {
  return (initialObserved) => {
    const initial = signatureOf({ observed: initialObserved });
    return listed.length > 0 && listed.every((issue) => initial.includes(signatureOf({ observed: issue })));
  };
}

function scenarioRuns({ response }: { response: Extract<RunnerResponse, { ok: true; command: "scenario run" }> }): RetryRun[] {
  return response.result.outcomes.map((outcome) => ({
    executionKey: outcome.executionKey,
    attemptId: outcome.attemptId,
    status: outcome.status,
    observed: outcome.observed,
    sameFailureAs: (initialObserved) => signatureOf({ observed: outcome.observed }) === signatureOf({ observed: initialObserved }),
  }));
}

function visualRuns({ response }: { response: Extract<RunnerResponse, { ok: true; command: "visual check" }> }): RetryRun[] {
  return response.result.executions.map((execution) => {
    const listed = listedVisualIssues({ issues: execution.issues });
    return {
      executionKey: execution.executionKey,
      attemptId: execution.attemptId,
      status: execution.status,
      observed: execution.status === "PASS" ? VISUAL_CHECK_RAN_SIGNATURE : listed.join("; "),
      sameFailureAs: sameVisualFailure({ listed }),
    };
  });
}

/**
 * `triage retry`: one fresh retry per initial FAIL, executed by the runner itself through `scenario run` as a replay on
 * the run's own dev target (so findings.md is not rewritten and the baseline barrier does not apply). Retries run in
 * parallel up to the scheduler's slots. The retry signature is the retry's observed text. Visual (VS-) executions are
 * retried through `visual check` instead, so the retry re-runs the geometry check that failed.
 */
export function createTriageRetryHandler(deps: TriageRetryDeps): CommandHandler<"triage retry"> {
  return async (request) => {
    const { runs, scenarioRun } = deps;
    const view = runs.activeRunView({ runId: request.runId });
    if (view === null) {
      return { ok: false, error: { code: "run-not-available", message: `run ${request.runId} is not an active run of this runner` } };
    }
    const loaded = loadSummary({ locator: runs, runId: request.runId });
    if (loaded.status === "failed") {
      return { ok: false, error: { code: loaded.code, message: loaded.message } };
    }
    const failedRows = new Map(loaded.summary.executions.filter((row) => row.status === "FAIL").map((row) => [row.executionKey, row]));
    const keys = [...new Set(request.executionKeys ?? failedRows.keys())];
    const notFailed = keys.filter((key) => !failedRows.has(key));
    if (notFailed.length > 0) {
      return { ok: false, error: { code: "initial-not-failed", message: `no initial FAIL row for: ${notFailed.join(", ")}; only failed executions are retried` } };
    }
    if (keys.length === 0) {
      return { ok: true, result: { retries: [] } };
    }

    const startedAt = new Date().toISOString();
    const target = { targetInstance: "dev", baseUrl: view.config.appUrl, instanceId: "triage-retry" } as const;
    const visualKeys = keys.filter((key) => failedRows.get(key)?.agent === "visual");
    const scenarioKeys = keys.filter((key) => !visualKeys.includes(key));
    const dispatches: RetryDispatch[] = [];
    if (scenarioKeys.length > 0) {
      dispatches.push({ kind: "scenario", keys: scenarioKeys, running: scenarioRun({ command: "scenario run", runId: request.runId, executionKeys: scenarioKeys, purpose: "triage", target }) });
    }
    // One `visual check` per key: they still share the slot scheduler, and each settles on its own against the deadline.
    for (const key of visualKeys) {
      dispatches.push({ kind: "visual", keys: [key], running: scenarioRun({ command: "visual check", runId: request.runId, executionKeys: [key], target }) });
    }
    const responses = await settleByDeadline({ dispatches, deadlineMs: request.deadlineMs });
    const deadlineSignature = `retry exceeded the ${request.deadlineMs} ms batch deadline`;
    const lateVisualKeys = dispatches.filter((dispatch, index) => dispatch.kind === "visual" && responses[index] === null).flatMap((dispatch) => dispatch.keys);
    const lateAttempts = lateVisualKeys.length === 0 ? new Map<string, string>() : await startedAttempts({ stepsPath: view.paths.stepsJsonl, keys: lateVisualKeys, startedAt });
    const late: TriageRetryOutcome[] = [];
    const retryRuns: RetryRun[] = [];
    for (const [index, response] of responses.entries()) {
      const dispatch = dispatches[index];
      if (dispatch === undefined) {
        continue;
      }
      if (response === null) {
        late.push(...dispatch.keys.map((executionKey): TriageRetryOutcome => ({ executionKey, attemptId: lateAttempts.get(executionKey) ?? null, retryStatus: "BLOCKED", retrySignature: deadlineSignature, verdict: "inconclusive" })));
        continue;
      }
      if (!response.ok) {
        if (dispatch.kind === "scenario") {
          return { ok: false, error: response.error };
        }
        // A visual retry that could not run is an inconclusive retry of that key, not a failure of the whole batch.
        late.push(...dispatch.keys.map((executionKey): TriageRetryOutcome => ({ executionKey, attemptId: null, retryStatus: "BLOCKED", retrySignature: `visual retry could not run: ${response.error.code}: ${response.error.message}`, verdict: "inconclusive" })));
        continue;
      }
      if (response.command === "scenario run") {
        retryRuns.push(...scenarioRuns({ response }));
      } else if (response.command === "visual check") {
        retryRuns.push(...visualRuns({ response }));
      } else {
        return { ok: false, error: { code: "internal-error", message: `unexpected response to retry dispatch: ${response.command}` } };
      }
    }
    if (retryRuns.length === 0 && responses.every((response) => response === null)) {
      // Nothing finished in time: same record as before for scenario keys; visual keys keep the attempt they started.
      appendGateSpan({ paths: view.paths, span: { bugId: null, gate: "triage-retry", startedAt, endedAt: new Date().toISOString(), browserExecutions: late.filter((retry) => retry.attemptId !== null).length, outcome: "deadline" } });
      return { ok: true, result: { retries: keys.map((executionKey) => late.find((retry) => retry.executionKey === executionKey) ?? { executionKey, attemptId: null, retryStatus: "BLOCKED", retrySignature: deadlineSignature, verdict: "inconclusive" }) } };
    }
    const retries: TriageRetryOutcome[] = keys.map((executionKey) => {
      const lateRetry = late.find((candidate) => candidate.executionKey === executionKey);
      if (lateRetry !== undefined) {
        return lateRetry;
      }
      const run = retryRuns.find((candidate) => candidate.executionKey === executionKey);
      const initial = failedRows.get(executionKey);
      if (run === undefined || initial === undefined) {
        return { executionKey, attemptId: null, retryStatus: "BLOCKED", retrySignature: null, verdict: "inconclusive" };
      }
      return {
        executionKey,
        attemptId: run.attemptId,
        retryStatus: run.status,
        retrySignature: run.status === "FAIL" || (run.status === "PASS" && run.observed === VISUAL_CHECK_RAN_SIGNATURE) ? signatureOf({ observed: run.observed }) : null,
        verdict: verdictFor({ retryStatus: run.status, sameFailure: run.sameFailureAs(initial.observed) }),
      };
    });
    const verdicts = [...new Set(retries.map((retry) => retry.verdict)), ...(responses.some((response) => response === null) ? ["deadline"] : [])].sort().join("+");
    appendGateSpan({ paths: view.paths, span: { bugId: null, gate: "triage-retry", startedAt, endedAt: new Date().toISOString(), browserExecutions: retries.filter((retry) => retry.attemptId !== null).length, outcome: verdicts } });
    return { ok: true, result: { retries } };
  };
}
