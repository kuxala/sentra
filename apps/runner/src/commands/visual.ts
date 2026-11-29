import { readFileSync } from "node:fs";
import { join } from "node:path";
import { allowsTargetHost, ScenarioPlanSchema } from "@sentra/contracts";
import type { PlanExecution, RunnerError, ScenarioPlan } from "@sentra/contracts";
import type { StepExecutor } from "../browser/execute-step";
import type { SessionManager } from "../browser/session-manager";
import type { RunManager } from "../run/run-manager";
import { runVisualChecks, writeVisualFindings } from "../visual/run-visual";
import { isLocalOrPrivateHost } from "../browser/network-policy";
import { ScenarioRunState } from "./scenario-run";
import type { CommandHandler } from "./registry";

export interface VisualCheckHandlerDeps {
  sessions: SessionManager;
  runs: Pick<RunManager, "activeRunView" | "admitWork">;
  executor: StepExecutor;
}

function failure(code: string, message: string): { ok: false; error: RunnerError } {
  return { ok: false, error: { code, message } };
}

type PlanRead = { ok: true; plan: ScenarioPlan } | { ok: false; error: RunnerError };

function readPlan({ planPath }: { planPath: string }): PlanRead {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(planPath, "utf8"));
  } catch {
    return failure("plan-not-available", "plan.json does not exist or is not JSON; write and validate the plan first");
  }
  const parsed = ScenarioPlanSchema.safeParse(raw);
  return parsed.success ? { ok: true, plan: parsed.data } : failure("plan-invalid", `plan.json does not match the contract: ${parsed.error.issues[0]?.message ?? "unknown"}`);
}

/**
 * `visual check`: runs the plan's visual (VS-) executions, or only the requested keys, and writes `VS/findings.md`.
 * Pass the same `ScenarioRunState` that `scenario run` uses so both see which baseline executions finished.
 */
export function createVisualCheckHandler({ sessions, runs, executor }: VisualCheckHandlerDeps, attempts: ScenarioRunState = new ScenarioRunState()): CommandHandler<"visual check"> {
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
    const planned = read.plan.executions.filter((execution) => execution.agent === "visual");
    const byKey = new Map(read.plan.executions.map((execution) => [execution.executionKey, execution]));
    const requested = request.executionKeys === undefined ? planned.map((execution) => execution.executionKey) : [...new Set(request.executionKeys)];
    const unknown = requested.filter((key) => !byKey.has(key));
    if (unknown.length > 0) {
      return failure("unknown-execution-key", `not in plan.json: ${unknown.join(", ")}`);
    }
    const notVisual = requested.filter((key) => byKey.get(key)?.agent !== "visual");
    if (notVisual.length > 0) {
      return failure("not-visual-execution", `visual check runs only visual-agent executions, not: ${notVisual.join(", ")}`);
    }
    const executions = requested.flatMap((key) => {
      const execution = byKey.get(key);
      return execution === undefined ? [] : [execution];
    });
    const baselineKeys = read.plan.executions
      .filter((execution: PlanExecution) => execution.profile.id === "desktop-baseline" && execution.support.status === "supported")
      .map((execution) => execution.executionKey);

    if (request.target !== undefined && !isLocalOrPrivateHost(new URL(request.target.baseUrl).hostname)) {
      return failure("host-not-local", `${new URL(request.target.baseUrl).hostname} is not a loopback or private host`);
    }
    if (request.target === undefined) {
      const devHostname = new URL(view.config.appUrl).hostname;
      if (!allowsTargetHost({ hostname: devHostname, targetMode: view.config.targetMode })) {
        return failure("host-not-local", `${devHostname} is not a loopback or private host`);
      }
    }
    const results = await runVisualChecks({ executions, run: view, sessions, executor, attempts, baselineKeys, target: request.target });
    // A replay on a worktree instance must not overwrite the dev-run VS findings.
    if (results.length > 0 && request.target === undefined) {
      try {
        writeVisualFindings({ findingsPath: join(view.paths.visualDir, "findings.md"), results, planKeys: planned.map((execution) => execution.executionKey) });
      } catch (error) {
        return failure("findings-write-failed", error instanceof Error ? error.message : String(error));
      }
    }
    return { ok: true, result: { executions: results.map((outcome) => ({ executionKey: outcome.executionKey, attemptId: outcome.attemptId, status: outcome.status, issues: outcome.issues })) } };
  };
}
