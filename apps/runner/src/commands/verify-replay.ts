import type { VerificationCoordinator } from "../verify/verify";
import type { CommandHandler } from "./registry";

/**
 * `verify replay`: the runner replays every required key on both verify targets of an awaiting-scenarios
 * verification and records them. Needs the daemon's shared coordinator; without it there is no live checkpoint.
 */
export function createVerifyReplayHandler(coordinator?: VerificationCoordinator): CommandHandler<"verify replay"> {
  return async (request) => {
    if (coordinator === undefined) {
      return { ok: false, error: { code: "not-implemented", message: "verify replay needs the shared verification coordinator; the registry does not pass it yet (use verify with replayMode runner)" } };
    }
    try { return { ok: true, result: await coordinator.replay({ runId: request.runId, bugId: request.bugId }) }; }
    catch (error) { return { ok: false, error: { code: "verify-replay-failed", message: error instanceof Error ? error.message : String(error) } }; }
  };
}
