import { readFileSync } from "node:fs";
import { ScenarioPlanSchema } from "@sentra/contracts";
import type { RunnerError, StepAgent } from "@sentra/contracts";
import type { StepExecutor, StepIdentity } from "../browser/execute-step";
import type { SessionManager } from "../browser/session-manager";
import type { RunManager } from "../run/run-manager";
import type { CommandHandler } from "./registry";

export interface StepHandlerDeps {
  sessions: SessionManager;
  runs: Pick<RunManager, "activeRunView" | "admitWork">;
  executor: StepExecutor;
}

function failure(code: string, message: string): { ok: false; error: RunnerError } {
  return { ok: false, error: { code, message } };
}

/** Agent folder and role follow the scenario key prefix; crawl, calibration and key-less steps are the runner's. */
function agentFor({ scenarioKey }: { scenarioKey: string | null }): StepAgent {
  if (scenarioKey === null) {
    return "runner";
  }
  if (scenarioKey.startsWith("FN-")) {
    return "functional";
  }
  if (scenarioKey.startsWith("CH-")) {
    return "chaos";
  }
  if (scenarioKey.startsWith("VS-")) {
    return "visual";
  }
  return "runner";
}

/** Logical scenario id: from plan.json when present, else the `FN-01` prefix of the execution key, else null. */
function scenarioIdFor({ planPath, executionKey }: { planPath: string; executionKey: string | null }): string | null {
  if (executionKey === null) {
    return null;
  }
  try {
    const plan = ScenarioPlanSchema.parse(JSON.parse(readFileSync(planPath, "utf8")));
    const execution = plan.executions.find((candidate) => candidate.executionKey === executionKey);
    if (execution !== undefined) {
      return execution.scenarioId;
    }
  } catch {
    // No readable plan yet (manual walkthrough): fall back to the key's own prefix.
  }
  return /^((?:FN|CH|VS)-\d+)/.exec(executionKey)?.[1] ?? null;
}

/**
 * `step`: one browser action in an open session -> one `steps.jsonl` line and one screenshot. The reply carries the
 * log entry itself (`entry.expectationMet`: true / false / null = no expectation; `entry.errorText`: non-null = the
 * action itself failed), the page title and a bracketed accessibility snapshot, both untrusted page data.
 */
export function createStepHandler({ sessions, runs, executor }: StepHandlerDeps): CommandHandler<"step"> {
  return async (request) => {
    const session = sessions.get(request.sessionId);
    if (session === undefined) {
      return failure("session-not-found", `session ${request.sessionId} is not open`);
    }
    if (session.runId !== request.runId) {
      return failure("session-run-mismatch", `session ${request.sessionId} belongs to ${session.runId === null ? "no run" : `run ${session.runId}`}`);
    }
    if (request.attemptId !== session.attemptId || request.targetInstance !== session.targetInstance) {
      return failure("session-attempt-mismatch", `session ${request.sessionId} was opened for attempt ${session.attemptId} on ${session.targetInstance}; open a fresh session for another attempt or target`);
    }
    if (request.scenarioKey !== null && request.scenarioKey !== session.executionKey) {
      return failure("scenario-key-mismatch", `scenarioKey must equal the session's execution key (${session.executionKey ?? "none: open the session with an executionKey"})`);
    }
    const admission = runs.admitWork({ runId: request.runId });
    if (!admission.ok) {
      return admission;
    }
    const view = runs.activeRunView({ runId: request.runId });
    if (view === null) {
      return failure("run-not-available", `run ${request.runId} is not an active run of this runner`);
    }
    const identity: StepIdentity = {
      runId: request.runId,
      agent: agentFor({ scenarioKey: request.scenarioKey }),
      scenarioId: scenarioIdFor({ planPath: view.paths.planJson, executionKey: session.executionKey }),
      executionKey: session.executionKey,
      scenarioKey: request.scenarioKey,
      purpose: request.purpose,
      attemptId: request.attemptId,
      bugId: request.bugId,
      targetInstance: request.targetInstance,
      // The harness marks repro steps; a model-supplied step is never in-repro.
      inRepro: false,
    };
    try {
      const result = await executor.execute({
        session,
        paths: view.paths,
        identity,
        action: request.action,
        caller: {
          modelLabel: request.modelLabel,
          usage: { inputTokens: request.inputTokens, outputTokens: request.outputTokens, costUsd: request.costUsd },
        },
        actionTimeoutMs: view.limits.limits.actionTimeoutMs,
        canonicalBaseUrl: view.config.appUrl,
        settle: "full",
      });
      return { ok: true, result: { entry: result.entry, title: result.title, snapshot: result.snapshot } };
    } catch (error) {
      return failure("step-log-failed", error instanceof Error ? error.message : String(error));
    }
  };
}
