import { readFileSync } from "node:fs";
import { ScenarioPlanSchema } from "@sentra/contracts";
import type { PlanExecution, ReproTarget, RunnerError, ScenarioOutcome, ScenarioPlan } from "@sentra/contracts";
import { executeScenario, workClassFor } from "../browser/execute-scenario";
import type { StepExecutor } from "../browser/execute-step";
import { isLocalOrPrivateHost } from "../browser/network-policy";
import type { SessionManager } from "../browser/session-manager";
import type { RunManager } from "../run/run-manager";
import { readStepLog } from "../run/step-log";
import type { CommandHandler } from "./registry";

export interface ScenarioRunHandlerDeps {
  sessions: SessionManager;
  runs: Pick<RunManager, "activeRunView" | "admitWork">;
  executor: StepExecutor;
}

function failure(code: string, message: string): { ok: false; error: RunnerError } {
  return { ok: false, error: { code, message } };
}

type PlanRead = { ok: true; plan: ScenarioPlan } | { ok: false; error: RunnerError };

function readPlan({ planPath }: { planPath: string }): PlanRead {
  let text: string;
  try {
    text = readFileSync(planPath, "utf8");
  } catch {
    return failure("plan-not-available", "plan.json does not exist in the run folder; write and validate the plan first");
  }
  const parsed = ScenarioPlanSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    return failure("plan-invalid", `plan.json does not match the contract: ${parsed.error.issues[0]?.message ?? "unknown"}`);
  }
  return { ok: true, plan: parsed.data };
}

/**
 * Per-daemon bookkeeping of attempt numbers and finished baseline executions. Attempt ids are `<executionKey>-a<n>`,
 * continued from `steps.jsonl` so a restarted daemon never reuses one.
 */
export class ScenarioRunState {
  private readonly attempts = new Map<string, number>();
  private readonly completedBaseline = new Map<string, Set<string>>();

  async nextAttemptId({ runId, executionKey, stepsPath }: { runId: string; executionKey: string; stepsPath: string }): Promise<string> {
    const mapKey = `${runId}|${executionKey}`;
    let last = this.attempts.get(mapKey);
    if (last === undefined) {
      const pattern = new RegExp(`^${executionKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-a(\\d+)$`);
      const logged = await readStepLog({ path: stepsPath }).catch(() => []);
      last = logged.reduce((highest, entry) => {
        const match = pattern.exec(entry.attemptId);
        return match === null ? highest : Math.max(highest, Number(match[1]));
      }, 0);
    }
    const next = last + 1;
    this.attempts.set(mapKey, next);
    return `${executionKey}-a${next}`;
  }

  markBaselineDone({ runId, executionKey }: { runId: string; executionKey: string }): void {
    const done = this.completedBaseline.get(runId) ?? new Set<string>();
    done.add(executionKey);
    this.completedBaseline.set(runId, done);
  }

  baselineDone({ runId }: { runId: string }): ReadonlySet<string> {
    return this.completedBaseline.get(runId) ?? new Set<string>();
  }
}

function blockedByBarrier({ execution, pending }: { execution: PlanExecution; pending: string[] }): ScenarioOutcome {
  const reason = `baseline barrier: baseline executions must complete first (pending: ${pending.join(", ")}); adverse executions never run ahead of them`;
  return { executionKey: execution.executionKey, attemptId: null, status: "BLOCKED", observed: `BLOCKED: ${reason}`, firedConditionIds: [], blockedReason: reason, unshapedPageEventIds: [] };
}

/**
 * `scenario run`: executes the selected plan executions deterministically. Executions advance concurrently up to the
 * scheduler's effective slot limit (each holds one lease); the baseline barrier keeps adverse executions behind the
 * desktop-baseline ones. Replays pass `target` (instance base URL); omitted means the run's dev target.
 */
export function createScenarioRunHandler({ sessions, runs, executor }: ScenarioRunHandlerDeps, state: ScenarioRunState = new ScenarioRunState()): CommandHandler<"scenario run"> {
  return async (request) => {
    const admission = runs.admitWork({ runId: request.runId });
    if (!admission.ok) {
      return admission;
    }
    const view = runs.activeRunView({ runId: request.runId });
    if (view === null) {
      return failure("run-not-available", `run ${request.runId} is not an active run of this runner`);
    }
    const read = readPlan({ planPath: view.paths.planJson });
    if (!read.ok) {
      return read;
    }
    const byKey = new Map(read.plan.executions.map((execution) => [execution.executionKey, execution]));
    const unknown = request.executionKeys.filter((key) => !byKey.has(key));
    if (unknown.length > 0) {
      return failure("unknown-execution-key", `not in plan.json: ${unknown.join(", ")}`);
    }
    const keys = [...new Set(request.executionKeys)];
    const executions = keys.map((key) => byKey.get(key)).filter((execution): execution is PlanExecution => execution !== undefined);

    const targetInstance: ReproTarget = request.target?.targetInstance ?? "dev";
    const targetBaseUrl = request.target?.baseUrl ?? view.config.appUrl;
    if (!isLocalOrPrivateHost(new URL(targetBaseUrl).hostname)) {
      return failure("host-not-local", `${new URL(targetBaseUrl).hostname} is not a loopback or private host`);
    }

    // Baseline barrier: adverse work waits for every supported baseline execution of the plan (this request's included).
    const isReplay = request.target !== undefined;
    const requiredBaseline = read.plan.executions.filter((execution) => workClassFor({ execution }) === "baseline" && execution.support.status === "supported").map((execution) => execution.executionKey);
    const barrierHeld = !isReplay && view.scheduler.stats().baselineBarrierHeld;
    const pendingBaseline = (): string[] => requiredBaseline.filter((key) => !state.baselineDone({ runId: request.runId }).has(key));

    const runOne = async (execution: PlanExecution): Promise<ScenarioOutcome> => {
      const attemptId = await state.nextAttemptId({ runId: request.runId, executionKey: execution.executionKey, stepsPath: view.paths.stepsJsonl });
      const outcome = await executeScenario({ execution, run: view, sessions, executor, attemptId, targetInstance, targetBaseUrl });
      if (!isReplay && workClassFor({ execution }) === "baseline" && outcome.status !== "BLOCKED") {
        state.markBaselineDone({ runId: request.runId, executionKey: execution.executionKey });
        if (pendingBaseline().length === 0) {
          view.scheduler.completeBaseline();
        }
      }
      return outcome;
    };

    const outcomesByKey = new Map<string, ScenarioOutcome>();
    const baselineRuns = executions
      .filter((execution) => workClassFor({ execution }) === "baseline")
      .map(async (execution) => outcomesByKey.set(execution.executionKey, await runOne(execution)));
    const baselineSettled = Promise.all(baselineRuns);
    const adverseRuns = executions
      .filter((execution) => workClassFor({ execution }) !== "baseline")
      .map(async (execution) => {
        if (!isReplay) {
          await baselineSettled;
          const pending = pendingBaseline();
          if (barrierHeld && pending.length > 0) {
            outcomesByKey.set(execution.executionKey, blockedByBarrier({ execution, pending }));
            return;
          }
        }
        outcomesByKey.set(execution.executionKey, await runOne(execution));
      });
    await Promise.all([baselineSettled, ...adverseRuns]);
    const outcomes = executions.flatMap((execution) => {
      const outcome = outcomesByKey.get(execution.executionKey);
      return outcome === undefined ? [] : [outcome];
    });
    return { ok: true, result: { outcomes } };
  };
}
