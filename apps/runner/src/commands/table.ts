import { loadSummary } from "../counting/load-summary";
import type { RunLocator } from "../counting/load-summary";
import { reportLocations } from "../counting/report-config";
import { buildPatchDiff } from "../instances/patch-fingerprint";
import { renderTable } from "../counting/tables";
import type { RunSummary } from "../counting/summary";
import type { CommandHandler } from "./registry";

/** Binary-safe diff of each verified fix worktree against the recorded commit, untracked files included (Team A's helper). */
async function readFixDiffs({ summary }: { summary: RunSummary }): Promise<Map<string, string>> {
  const diffs = new Map<string, string>();
  for (const bugId of summary.verifiedBugIds) {
    const view = summary.verifyByBug.get(bugId);
    if (view?.kind !== "result") {
      continue;
    }
    const diff = await buildPatchDiff({ worktreePath: view.result.worktreePath, recordedCommit: summary.model.record.config.commitSha });
    diffs.set(bugId, diff.ok ? (diff.diff.trim() === "" ? "(empty diff)" : diff.diff.trimEnd()) : `(diff unavailable: ${diff.reason})`);
  }
  return diffs;
}

/** `table <phase>`: markdown computed from files on disk, never written by a model. */
export function createTableHandler(locator: RunLocator): CommandHandler<"table"> {
  return async (request) => {
    const loaded = loadSummary({ locator, runId: request.runId });
    if (loaded.status === "failed") {
      return { ok: false, error: { code: loaded.code, message: loaded.message } };
    }
    const { summary, paths } = loaded;
    if (request.phase !== "final") {
      return { ok: true, result: { markdown: renderTable({ summary, phase: request.phase }) } };
    }
    const reportPath = reportLocations({ reportDir: paths.reportDir }).htmlPath;
    const fixDiffs = await readFixDiffs({ summary });
    return { ok: true, result: { markdown: renderTable({ summary, phase: "final", reportPath, fixDiffs }) } };
  };
}
