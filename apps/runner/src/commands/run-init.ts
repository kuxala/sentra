import type { RunManager } from "../run/run-manager";
import type { CommandHandler } from "./registry";

/** `run init`: validate, lock, preflight, start the app if needed. All logic lives in `RunManager`. */
export function createRunInitHandler(runs: RunManager): CommandHandler<"run init"> {
  return (request) => runs.init(request);
}
