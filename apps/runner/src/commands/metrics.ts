import { loadSummary } from "../counting/load-summary";
import type { RunLocator } from "../counting/load-summary";
import { buildMetrics } from "../counting/metrics";
import { writeJsonAtomic } from "../run/run-folder";
import type { CommandHandler } from "./registry";

/** `metrics`: counts `metrics.json` from the run folder's files and persists it there. */
export function createMetricsHandler(locator: RunLocator): CommandHandler<"metrics"> {
  return async (request) => {
    const loaded = loadSummary({ locator, runId: request.runId });
    if (loaded.status === "failed") {
      return { ok: false, error: { code: loaded.code, message: loaded.message } };
    }
    const built = buildMetrics({ summary: loaded.summary });
    if (built.status === "failed") {
      return { ok: false, error: { code: built.code, message: built.message } };
    }
    writeJsonAtomic({ path: loaded.paths.metricsJson, value: built.metrics });
    return { ok: true, result: { metrics: built.metrics, path: loaded.paths.metricsJson } };
  };
}
