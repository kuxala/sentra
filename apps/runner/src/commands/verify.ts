import type { VerificationCoordinator } from "../verify/verify";
import type { CommandHandler } from "./registry";

export function createVerifyHandler(coordinator: VerificationCoordinator): CommandHandler<"verify"> {
  return async (request) => {
    try {
      const verify = await coordinator.start(request);
      // Runner mode continues into the replays in the same call instead of answering awaiting-scenarios.
      if (request.replayMode === "runner" && verify.state.status === "awaiting-scenarios") {
        return { ok: true, result: { verify: (await coordinator.replay({ runId: request.runId, bugId: request.bugId })).verify } };
      }
      return { ok: true, result: { verify } };
    }
    catch (error) { return { ok: false, error: { code: "verify-failed", message: error instanceof Error ? error.message : String(error) } }; }
  };
}
export function createVerifyRecordScenariosHandler(coordinator: VerificationCoordinator): CommandHandler<"verify record-scenarios"> {
  return async (request) => {
    try { return { ok: true, result: { verify: await coordinator.record(request) } }; }
    catch (error) { return { ok: false, error: { code: "verify-record-failed", message: error instanceof Error ? error.message : String(error) } }; }
  };
}
