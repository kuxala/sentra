import type { RunManager } from "../run/run-manager";
import type { CommandHandler } from "./registry";

export function createRunPhaseHandler(runs: RunManager): CommandHandler<"run phase"> {
  return (request) => runs.phase({ runId: request.runId, phase: request.phase });
}

export function createRunEndHandler(runs: RunManager): CommandHandler<"run end"> {
  return (request) => runs.end({ runId: request.runId, state: request.state, reason: request.reason });
}

export function createRunStopHandler(runs: RunManager): CommandHandler<"run stop"> {
  return (request) => runs.stop({ runId: request.runId, reason: request.reason });
}

export function createRunRecoverHandler(runs: RunManager): CommandHandler<"run recover"> {
  return (request) => runs.recover({ repoPath: request.repoPath, runId: request.runId });
}

export function createRunReadyHandler(runs: RunManager): CommandHandler<"run ready"> {
  return (request) => runs.ready({ runId: request.runId });
}
