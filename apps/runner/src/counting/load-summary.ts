import type { RunPaths } from "../run/run-folder";
import { readRun } from "./read-run";
import { summarizeRun } from "./summary";
import type { RunSummary } from "./summary";

/** What the counting commands need from the runner: where a run lives. `RunManager` satisfies this structurally. */
export interface RunLocator {
  locateRun(params: { runId: string }): { paths: RunPaths } | null;
}

export type LoadSummaryResult =
  | { status: "ok"; summary: RunSummary; paths: RunPaths }
  | { status: "failed"; code: string; message: string };

export function loadSummary({ locator, runId }: { locator: RunLocator; runId: string }): LoadSummaryResult {
  const location = locator.locateRun({ runId });
  if (location === null) {
    return { status: "failed", code: "run-not-available", message: `run ${runId} is not known to this runner` };
  }
  const read = readRun({ paths: location.paths });
  if (read.status === "failed") {
    return {
      status: "failed",
      code: "run-unreadable",
      message: read.problems.map((problem) => `${problem.path}: ${problem.message}`).join("; "),
    };
  }
  return { status: "ok", summary: summarizeRun({ model: read.model }), paths: location.paths };
}
