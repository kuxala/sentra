import { checkBaselines } from "../verify/baseline";
import type { VerificationDeps } from "../verify/baseline";
import type { CommandHandler } from "./registry";

export function createBaselineCheckHandler(deps: VerificationDeps): CommandHandler<"baseline check"> {
  return async (request) => {
    try {
      const { results, reused } = await checkBaselines({ runId: request.runId, bugIds: request.bugIds }, deps);
      return { ok: true, result: { results, reused } };
    } catch (error) { return { ok: false, error: { code: "baseline-failed", message: error instanceof Error ? error.message : String(error) } }; }
  };
}
