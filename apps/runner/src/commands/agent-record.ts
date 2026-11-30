import { AgentSpanSchema } from "@sentra/contracts";
import type { RunManager } from "../run/run-manager";
import { appendAgentSpan } from "../run/run-folder";
import type { CommandHandler } from "./registry";

type RunAccess = Pick<RunManager, "locateRun">;

/**
 * `agent record`: the orchestrator reports one finished subagent (role, model, caller-reported times and tokens).
 * Validated, then appended to the run's `timings.json`. Works for an ended run too, so late reports are not lost.
 */
export function createAgentRecordHandler(runs: RunAccess): CommandHandler<"agent record"> {
  return async ({ runId, span }) => {
    const location = runs.locateRun({ runId });
    if (location === null) {
      return { ok: false, error: { code: "run-not-available", message: `run ${runId} is not known to this runner` } };
    }
    const parsed = AgentSpanSchema.safeParse(span);
    if (!parsed.success) {
      return { ok: false, error: { code: "invalid-agent-span", message: parsed.error.issues[0]?.message ?? "invalid agent span" } };
    }
    try {
      appendAgentSpan({ paths: location.paths, span: parsed.data });
    } catch (error) {
      return { ok: false, error: { code: "timings-write-failed", message: error instanceof Error ? error.message : String(error) } };
    }
    return { ok: true, result: { span: parsed.data } };
  };
}
