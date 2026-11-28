import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile, unlink } from "node:fs/promises";
import { ProfilesDocumentSchema, RouteMapSchema, RunRecordSchema } from "@sentra/contracts";
import type { PlanValidationResult, RouteMap } from "@sentra/contracts";
import type { RunManager } from "../run/run-manager";
import type { RunPaths } from "../run/run-folder";
import { renderScenarioPlan, validateScenarioPlan } from "../map/scenario-plan";
import type { CommandHandler } from "./registry";

interface ReadPlanParams { paths: RunPaths }
interface ValidatedPlanArtifact { validation: PlanValidationResult; routeMap: RouteMap }
async function readValidatedPlan({ paths }: ReadPlanParams): Promise<ValidatedPlanArtifact> {
  const [input, routes, record, profiles] = await Promise.all([
    readFile(paths.planJson, "utf8"), readFile(paths.routesJson, "utf8"),
    readFile(paths.runJson, "utf8"), readFile(paths.profilesJson, "utf8"),
  ]);
  const raw: unknown = JSON.parse(input);
  const routeMap = RouteMapSchema.parse(JSON.parse(routes));
  const run = RunRecordSchema.parse(JSON.parse(record));
  if (run.config.runId !== paths.runId) throw new Error("Run artifact does not match requested run id");
  return { routeMap, validation: validateScenarioPlan({ input: raw, routeMap, config: run.config, profiles: ProfilesDocumentSchema.parse(JSON.parse(profiles)) }) };
}

export function createPlanValidateHandler(runs: RunManager): CommandHandler<"plan validate"> {
  return async (request) => {
    const location = runs.locateRun({ runId: request.runId });
    if (location === null) return { ok: false, error: { code: "unknown-run", message: `Unknown run ${request.runId}` } };
    try {
      return { ok: true, result: (await readValidatedPlan({ paths: location.paths })).validation };
    } catch (error) {
      return { ok: false, error: { code: "invalid-plan-artifact", message: error instanceof Error ? error.message : String(error) } };
    }
  };
}

export function createPlanRenderHandler(runs: RunManager): CommandHandler<"plan render"> {
  return async (request) => {
    const location = runs.locateRun({ runId: request.runId });
    if (location === null) return { ok: false, error: { code: "unknown-run", message: `Unknown run ${request.runId}` } };
    const temporary = `${location.paths.planMd}.${randomUUID()}.tmp`;
    try {
      const { validation: result, routeMap } = await readValidatedPlan({ paths: location.paths });
      if (!result.valid) return { ok: false, error: { code: "invalid-plan", message: `${result.issues.join("; ")}. Available flows: ${result.availableFlowNames.join(", ")}` } };
      await writeFile(temporary, renderScenarioPlan({ plan: result.plan, routeMap }), "utf8");
      await rename(temporary, location.paths.planMd);
      return { ok: true, result: { path: location.paths.planMd } };
    } catch (error) {
      return { ok: false, error: { code: "invalid-plan-artifact", message: error instanceof Error ? error.message : String(error) } };
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  };
}
