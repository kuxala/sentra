import { readFile } from "node:fs/promises";
import { RouteMapSchema } from "@sentra/contracts";
import type { RunManager } from "../run/run-manager";
import { validateWalkthroughFile, walkthroughStatus } from "../map/walkthroughs";
import { readPlanContext } from "./plan";
import type { PlanContext } from "./plan";
import type { CommandHandler } from "./registry";

/** `walkthrough status`: freshness of brief, index and every listed doc, plus a check of fresh docs against the current rules. */
export function createWalkthroughStatusHandler(runs: RunManager): CommandHandler<"walkthrough status"> {
  return async (request) => {
    const location = runs.locateRun({ runId: request.runId });
    if (location === null) return { ok: false, error: { code: "unknown-run", message: `Unknown run ${request.runId}` } };
    let routeCount: number;
    try {
      routeCount = RouteMapSchema.parse(JSON.parse(await readFile(location.paths.routesJson, "utf8"))).routes.length;
    } catch (error) {
      return { ok: false, error: { code: "routes-unavailable", message: `routes.json is missing or invalid; run map first (${error instanceof Error ? error.message : String(error)})` } };
    }
    const context = await readPlanContext({ paths: location.paths }).catch(() => null);
    const rules = context === null ? undefined : { routeMap: context.routeMap, config: context.run.config, profiles: context.profiles };
    return { ok: true, result: await walkthroughStatus({ repoPath: location.paths.repoPath, routeCount, rules }) };
  };
}

/** `walkthrough validate`: every issue as `<json path>: <message>`; on success the file gets its blobs and `validatedAt`. */
export function createWalkthroughValidateHandler(runs: RunManager): CommandHandler<"walkthrough validate"> {
  return async (request) => {
    const location = runs.locateRun({ runId: request.runId });
    if (location === null) return { ok: false, error: { code: "unknown-run", message: `Unknown run ${request.runId}` } };
    let context: PlanContext;
    try {
      context = await readPlanContext({ paths: location.paths });
    } catch (error) {
      return { ok: false, error: { code: "invalid-plan-artifact", message: error instanceof Error ? error.message : String(error) } };
    }
    const outcome = await validateWalkthroughFile({
      repoPath: location.paths.repoPath,
      file: request.file,
      routeMap: context.routeMap,
      config: context.run.config,
      profiles: context.profiles,
    });
    if (!outcome.ok) return { ok: false, error: { code: outcome.code, message: `${request.file}: ${outcome.issues.length} issue(s): ${outcome.issues.join("; ")}` } };
    return { ok: true, result: outcome.result };
  };
}
