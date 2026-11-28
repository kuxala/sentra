import type { RunManager } from "../run/run-manager";
import type { StepExecutor } from "../browser/execute-step";
import type { SessionManager } from "../browser/session-manager";
import { checkRepro, runRepro } from "../repro/run-repro";
import type { ReproAttemptState, ReproPurpose } from "../repro/run-repro";
import type { CommandHandler } from "./registry";

export interface ReproHandlerDeps {
  sessions: SessionManager;
  runs: Pick<RunManager, "activeRunView" | "admitWork">;
  executor: StepExecutor;
}

/**
 * `repro run <bugId> --target dev|worktree-before|worktree-after [--baseUrl <url>]`: one attempt, one `ReproResult`
 * appended to `repro/results.jsonl`. `worktree-after` steps carry purpose `verify`, the others `repro`.
 * The worktree targets need `--baseUrl` (instance owned by P8).
 */
export function createReproRunHandler({ sessions, runs, executor }: ReproHandlerDeps, attempts?: ReproAttemptState): CommandHandler<"repro run"> {
  return async (request) => {
    const admission = runs.admitWork({ runId: request.runId });
    if (!admission.ok) {
      return admission;
    }
    const view = runs.activeRunView({ runId: request.runId });
    if (view === null) {
      return { ok: false, error: { code: "run-not-available", message: `run ${request.runId} is not an active run of this runner` } };
    }
    const purpose: ReproPurpose = request.target === "worktree-after" ? "verify" : "repro";
    const outcome = await runRepro({ run: view, sessions, executor, bugId: request.bugId, target: request.target, baseUrl: request.baseUrl, purpose, attempts });
    return outcome.ok ? { ok: true, result: { result: outcome.result } } : outcome;
  };
}

/** `repro check <bugId>`: two fresh dev attempts; reproduced only when both show the same defect signature. */
export function createReproCheckHandler({ sessions, runs, executor }: ReproHandlerDeps, attempts?: ReproAttemptState): CommandHandler<"repro check"> {
  return async (request) => {
    const admission = runs.admitWork({ runId: request.runId });
    if (!admission.ok) {
      return admission;
    }
    const view = runs.activeRunView({ runId: request.runId });
    if (view === null) {
      return { ok: false, error: { code: "run-not-available", message: `run ${request.runId} is not an active run of this runner` } };
    }
    const outcome = await checkRepro({ run: view, sessions, executor, bugId: request.bugId, attempts });
    return outcome.ok ? { ok: true, result: outcome.value } : outcome;
  };
}
