import type { VerificationCoordinator } from "../verify/verify";
import type { CommandHandler } from "./registry";

export function createVerifyHandler(coordinator: VerificationCoordinator): CommandHandler<"verify"> {
  return async (request) => {
    try { return { ok: true, result: { verify: await coordinator.start(request) } }; }
    catch (error) { return { ok: false, error: { code: "verify-failed", message: error instanceof Error ? error.message : String(error) } }; }
  };
}
export function createVerifyRecordScenariosHandler(coordinator: VerificationCoordinator): CommandHandler<"verify record-scenarios"> {
  return async (request) => {
    try { return { ok: true, result: { verify: await coordinator.record(request) } }; }
    catch (error) { return { ok: false, error: { code: "verify-record-failed", message: error instanceof Error ? error.message : String(error) } }; }
  };
}
