import type { RunnerRequest, RunnerResponse, TriageRetryOutcome, TriageRetryVerdict } from "@sentra/contracts";
import { loadSummary } from "../counting/load-summary";
import type { RunLocator } from "../counting/load-summary";
import type { RunManager } from "../run/run-manager";
import { appendGateSpan } from "../run/run-folder";
import type { CommandHandler } from "./registry";

type ScenarioRunRequest = Extract<RunnerRequest, { command: "scenario run" }>;

export interface TriageRetryDeps {
  runs: Pick<RunManager, "activeRunView"> & RunLocator;
  /** Dispatches through the registry, so retries share attempt numbering and the slot scheduler with every other scenario run. */
  scenarioRun: (request: ScenarioRunRequest) => Promise<RunnerResponse>;
}

interface VerdictParams {
  retryStatus: TriageRetryOutcome["retryStatus"];
  initialObserved: string;
  retryObserved: string;
}

/** `findings.md` cells escape pipes and fold lines, so both sides are compared with those differences removed. */
function signatureOf({ observed }: { observed: string }): string {
  return observed.replace(/[\s|\\]+/g, " ").trim();
}

/** Same engine, profile, setup, triggers and seed: a pass is flaky; the same failure is stable; anything else is not decidable. */
function verdictFor({ retryStatus, initialObserved, retryObserved }: VerdictParams): TriageRetryVerdict {
  if (retryStatus === "PASS") {
    return "flaky";
  }
  if (retryStatus === "FAIL" && signatureOf({ observed: retryObserved }) === signatureOf({ observed: initialObserved })) {
    return "stable-fail";
  }
  return "inconclusive";
}

interface DeadlineParams {
  running: Promise<RunnerResponse>;
  deadlineMs: number;
}

/** The batch response, or null when the deadline passed first (the retries keep running and are ignored). */
async function withDeadline({ running, deadlineMs }: DeadlineParams): Promise<RunnerResponse | null> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deadlineMs);
  });
  try {
    return await Promise.race([running, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `triage retry`: one fresh retry per initial FAIL, executed by the runner itself through `scenario run` as a replay on
 * the run's own dev target (so findings.md is not rewritten and the baseline barrier does not apply). Retries run in
 * parallel up to the scheduler's slots. The retry signature is the retry's observed text.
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
    const running = scenarioRun({
      command: "scenario run",
      runId: request.runId,
      executionKeys: keys,
      purpose: "triage",
      target: { targetInstance: "dev", baseUrl: view.config.appUrl, instanceId: "triage-retry" },
    });
    const response = request.deadlineMs === undefined ? await running : await withDeadline({ running, deadlineMs: request.deadlineMs });
    if (response === null) {
      const retries: TriageRetryOutcome[] = keys.map((executionKey) => ({ executionKey, attemptId: null, retryStatus: "BLOCKED", retrySignature: `retry exceeded the ${request.deadlineMs} ms batch deadline`, verdict: "inconclusive" }));
      appendGateSpan({ paths: view.paths, span: { bugId: null, gate: "triage-retry", startedAt, endedAt: new Date().toISOString(), browserExecutions: 0, outcome: "deadline" } });
      return { ok: true, result: { retries } };
    }
    if (!response.ok || response.command !== "scenario run") {
      return { ok: false, error: response.ok ? { code: "internal-error", message: "unexpected response to scenario run" } : response.error };
    }
    const retries: TriageRetryOutcome[] = keys.map((executionKey) => {
      const outcome = response.result.outcomes.find((candidate) => candidate.executionKey === executionKey);
      const initial = failedRows.get(executionKey);
      if (outcome === undefined || initial === undefined) {
        return { executionKey, attemptId: null, retryStatus: "BLOCKED", retrySignature: null, verdict: "inconclusive" };
      }
      return {
        executionKey,
        attemptId: outcome.attemptId,
        retryStatus: outcome.status,
        retrySignature: outcome.status === "FAIL" ? signatureOf({ observed: outcome.observed }) : null,
        verdict: verdictFor({ retryStatus: outcome.status, initialObserved: initial.observed, retryObserved: outcome.observed }),
      };
    });
    const verdicts = [...new Set(retries.map((retry) => retry.verdict))].sort().join("+");
    appendGateSpan({ paths: view.paths, span: { bugId: null, gate: "triage-retry", startedAt, endedAt: new Date().toISOString(), browserExecutions: retries.filter((retry) => retry.attemptId !== null).length, outcome: verdicts } });
    return { ok: true, result: { retries } };
  };
}
