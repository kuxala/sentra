import { existsSync } from "node:fs";
import { loadSummary } from "../counting/load-summary";
import type { RunLocator } from "../counting/load-summary";
import { buildMetrics } from "../counting/metrics";
import { reportLocations } from "../counting/report-config";
import { buildRunSummaryText } from "../counting/summary-text";
import type { CommandHandler } from "./registry";

/** `run summary`: short plain-text result of a run plus a file:// link to its HTML report. Read-only. */
export function createRunSummaryHandler(locator: RunLocator): CommandHandler<"run summary"> {
  return async (request) => {
    const loaded = loadSummary({ locator, runId: request.runId });
    if (loaded.status === "failed") {
      return { ok: false, error: { code: loaded.code, message: loaded.message } };
    }
    const built = buildMetrics({ summary: loaded.summary });
    if (built.status === "failed") {
      return { ok: false, error: { code: built.code, message: built.message } };
    }
    const { htmlPath } = reportLocations({ reportDir: loaded.paths.reportDir });
    const reportPath = existsSync(htmlPath) ? htmlPath : null;
    const text = buildRunSummaryText({ summary: loaded.summary, metrics: built.metrics, reportPath });
    return { ok: true, result: { text, reportPath } };
  };
}
