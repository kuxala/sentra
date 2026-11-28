import type { RunManager } from "../run/run-manager";
import type { CommandHandler } from "./registry";

/** `capacity calibrate`: controlled ramp on the run's declared disposable fixture. */
export function createCapacityCalibrateHandler(runs: RunManager): CommandHandler<"capacity calibrate"> {
  return (request) => runs.calibrate(request);
}
