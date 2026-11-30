import { readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { allowsTargetHost, ScenarioPlanSchema } from "@sentra/contracts";
import type { DeferredExecution, PlanExecution, ReproTarget, RunnerError, ScenarioOutcome, ScenarioPlan } from "@sentra/contracts";
import { executeScenario, workClassFor } from "../browser/execute-scenario";
import type { StepExecutor } from "../browser/execute-step";
import { LOGIN_FAILED, loginOutcomesOf } from "../browser/login";
import { isLocalOrPrivateHost, LOCAL_WRITE_DENIED, PUBLIC_WRITE_BLOCKED } from "../browser/network-policy";
import type { SessionManager } from "../browser/session-manager";
import { writeScenarioFindings } from "../findings/agent-findings";
import type { ScenarioFindingRow, ScenarioFindingsAgent } from "../findings/agent-findings";
import type { RunManager } from "../run/run-manager";
import type { RunPaths } from "../run/run-folder";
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
 * Attempt numbers per run and execution key, shared by every `ScenarioRunState` of the daemon (the command handlers'
 * and the verification coordinator's), so concurrent replays never hand out the same attempt id.
 */
const sharedAttemptNumbers = new Map<string, number>();

/**
 * Per-daemon bookkeeping of attempt numbers and finished baseline executions. Attempt ids are `<executionKey>-a<n>`,
 * continued from `steps.jsonl` so a restarted daemon never reuses one.
 */
export class ScenarioRunState {
  private readonly completedBaseline = new Map<string, Set<string>>();

  async nextAttemptId({ runId, executionKey, stepsPath }: { runId: string; executionKey: string; stepsPath: string }): Promise<string> {
    const mapKey = `${runId}|${executionKey}`;
    let logged = 0;
    if (!sharedAttemptNumbers.has(mapKey)) {
      const pattern = new RegExp(`^${executionKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-a(\\d+)$`);
      const entries = await readStepLog({ path: stepsPath }).catch(() => []);
      logged = entries.reduce((highest, entry) => {
        const match = pattern.exec(entry.attemptId);
        return match === null ? highest : Math.max(highest, Number(match[1]));
      }, 0);
    }
    // Read and bumped with no await in between: two callers that both awaited the log still get different numbers.
    const next = Math.max(sharedAttemptNumbers.get(mapKey) ?? 0, logged) + 1;
    sharedAttemptNumbers.set(mapKey, next);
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

interface FindingsRowsParams {
  executions: PlanExecution[];
  outcomes: ScenarioOutcome[];
  deferredKeys: ReadonlySet<string>;
  stepsPath: string;
  runFolder: string;
}

/** Rows for the executions that actually ran (barrier-held ones get none); evidence is the attempt's last captured screenshot. */
async function findingsRowsByAgent({ executions, outcomes, deferredKeys, stepsPath, runFolder }: FindingsRowsParams): Promise<Map<ScenarioFindingsAgent, ScenarioFindingRow[]>> {
  const logged = await readStepLog({ path: stepsPath });
  const agentByKey = new Map(executions.map((execution) => [execution.executionKey, execution.agent]));
  const rowsByAgent = new Map<ScenarioFindingsAgent, ScenarioFindingRow[]>();
  for (const outcome of outcomes) {
    const agent = agentByKey.get(outcome.executionKey);
    if (deferredKeys.has(outcome.executionKey) || (agent !== "functional" && agent !== "chaos")) {
      continue;
    }
    const lastShot = logged
      .filter((entry) => entry.attemptId === outcome.attemptId)
      .flatMap((entry) => (entry.screenshot.status === "captured" ? [entry.screenshot.path] : []))
      .at(-1);
    const row: ScenarioFindingRow = {
      executionKey: outcome.executionKey,
      status: outcome.status,
      observed: outcome.observed,
      evidence: lastShot === undefined ? [] : [isAbsolute(lastShot) ? relative(runFolder, lastShot) : lastShot],
    };
    rowsByAgent.set(agent, [...(rowsByAgent.get(agent) ?? []), row]);
  }
  return rowsByAgent;
}

interface WriteFindingsParams {
  paths: RunPaths;
  plan: ScenarioPlan;
  rowsByAgent: Map<ScenarioFindingsAgent, ScenarioFindingRow[]>;
}

function writeFindings({ paths, plan, rowsByAgent }: WriteFindingsParams): void {
  const folderByAgent: Record<ScenarioFindingsAgent, string> = { functional: paths.functionalDir, chaos: paths.chaosDir };
  for (const [agent, rows] of rowsByAgent) {
    writeScenarioFindings({
      findingsPath: join(folderByAgent[agent], "findings.md"),
      agent,
      rows,
      planKeys: plan.executions.filter((execution) => execution.agent === agent).map((execution) => execution.executionKey),
    });
  }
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
    const targetHostname = new URL(targetBaseUrl).hostname;
    // A replay always points at a local instance; the run's dev target follows its target mode.
    const targetAllowed = request.target !== undefined
      ? isLocalOrPrivateHost(targetHostname)
      : allowsTargetHost({ hostname: targetHostname, targetMode: view.config.targetMode });
    if (!targetAllowed) {
      return failure("host-not-local", `${targetHostname} is not a loopback or private host`);
    }

    // Baseline barrier: adverse work waits for every supported baseline execution of the plan (this request's included).
    const isReplay = request.target !== undefined;
    const requiredBaseline = read.plan.executions.filter((execution) => workClassFor({ execution }) === "baseline" && execution.support.status === "supported").map((execution) => execution.executionKey);
    const barrierHeld = !isReplay && view.scheduler.stats().baselineBarrierHeld;
    const pendingBaseline = (): string[] => requiredBaseline.filter((key) => !state.baselineDone({ runId: request.runId }).has(key));

    const runOne = async (execution: PlanExecution): Promise<ScenarioOutcome> => {
      const attemptId = await state.nextAttemptId({ runId: request.runId, executionKey: execution.executionKey, stepsPath: view.paths.stepsJsonl });
      const outcome = await executeScenario({ execution, run: view, sessions, executor, attemptId, targetInstance, targetBaseUrl, purpose: request.purpose });
      // A baseline stopped by the public write guard was still attempted (the live site simply forbids writes),
      // so it must not hold adverse work forever; same for a local write denied without a fixture. Other BLOCKED baselines stay pending.
      const baselineAttempted = outcome.status !== "BLOCKED" || outcome.blockedReason === PUBLIC_WRITE_BLOCKED
        || outcome.blockedReason?.startsWith(LOCAL_WRITE_DENIED) === true || outcome.blockedReason?.startsWith(LOGIN_FAILED) === true;
      if (!isReplay && workClassFor({ execution }) === "baseline" && baselineAttempted) {
        state.markBaselineDone({ runId: request.runId, executionKey: execution.executionKey });
        if (pendingBaseline().length === 0) {
          view.scheduler.completeBaseline();
        }
      }
      return outcome;
    };

    const outcomesByKey = new Map<string, ScenarioOutcome>();
    const deferred: DeferredExecution[] = [];
    const baselineByScenario = new Map<string, Promise<unknown>[]>();
    const baselineRuns = executions
      .filter((execution) => workClassFor({ execution }) === "baseline")
      .map((execution) => {
        const done = (async () => outcomesByKey.set(execution.executionKey, await runOne(execution)))();
        baselineByScenario.set(execution.scenarioId, [...(baselineByScenario.get(execution.scenarioId) ?? []), done]);
        return done;
      });
    const baselineSettled = Promise.all(baselineRuns);
    const adverseRuns = executions
      .filter((execution) => workClassFor({ execution }) !== "baseline")
      .map(async (execution) => {
        if (!isReplay) {
          await Promise.all(baselineByScenario.get(execution.scenarioId) ?? []);
          const pending = requiredBaseline.filter((key) => byKey.get(key)?.scenarioId === execution.scenarioId && !state.baselineDone({ runId: request.runId }).has(key));
          if (barrierHeld && pending.length > 0) {
            outcomesByKey.set(execution.executionKey, blockedByBarrier({ execution, pending }));
            deferred.push({ executionKey: execution.executionKey, code: "baseline-barrier-held", pending });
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
    // A replay on a worktree target (verify) never overwrites the dev findings.
    if (!isReplay) {
      try {
        const rowsByAgent = await findingsRowsByAgent({
          executions: read.plan.executions,
          outcomes,
          deferredKeys: new Set(deferred.map((entry) => entry.executionKey)),
          stepsPath: view.paths.stepsJsonl,
          runFolder: view.paths.runFolder,
        });
        writeFindings({ paths: view.paths, plan: read.plan, rowsByAgent });
      } catch (error) {
        return failure("findings-write-failed", error instanceof Error ? error.message : String(error));
      }
    }
    const loginPairs = new Set(executions.flatMap((execution) => (execution.as === undefined ? [] : [`${execution.as}|${execution.profile.id}`])));
    const logins = loginPairs.size === 0 ? [] : await loginOutcomesOf({ runId: request.runId, pairs: loginPairs });
    return { ok: true, result: { outcomes, deferred, ...(logins.length === 0 ? {} : { logins }) } };
  };
}
