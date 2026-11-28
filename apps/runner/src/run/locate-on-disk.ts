import { existsSync } from "node:fs";
import { RunRecordSchema } from "@sentra/contracts";
import { readJsonFile, runPathsFor } from "./run-folder";
import type { RunPaths } from "./run-folder";

export interface LocateOnDiskParams {
  runId: string;
  repoPaths: readonly string[];
}

/**
 * Read-only lookup of an ended run under `<repo>/.sentra/runs/<runId>/` for a daemon that did not
 * end it (restart). `run.json` must parse through the contract and carry the same run id, and the
 * run must be terminal: a live run is only ever served from memory.
 */
export function locateRunOnDisk({ runId, repoPaths }: LocateOnDiskParams): { paths: RunPaths } | null {
  for (const repoPath of repoPaths) {
    const paths = runPathsFor({ repoPath, runId });
    if (!existsSync(paths.runJson)) {
      continue;
    }
    try {
      const record = RunRecordSchema.parse(readJsonFile({ path: paths.runJson }));
      if (record.config.runId === runId && ["finished", "failed", "cancelled", "timed-out"].includes(record.state.phase)) {
        return { paths };
      }
    } catch {
      // Unreadable or invalid run.json: not a run this runner can serve.
    }
  }
  return null;
}
