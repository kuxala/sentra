import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { DiffSummarySchema, ProfilesDocumentSchema, RouteMapSchema, RunRecordSchema } from "@sentra/contracts";
import type { DiffSummary, PlanValidationResult, ProfilesDocument, RouteMap, RunRecord } from "@sentra/contracts";
import type { RunManager } from "../run/run-manager";
import { writeJsonAtomic } from "../run/run-folder";
import { loginAvailabilityOf, readRepoConfig } from "../run/repo-config";
import type { RepoConfigParams } from "../run/repo-config";
import type { RunPaths } from "../run/run-folder";
import { compilePlan, withDeclaredRoutes } from "../map/compile-plan";
import { renderScenarioPlan, validateScenarioPlan } from "../map/scenario-plan";
import { compileWalkthroughs } from "../map/walkthroughs";
import type { CompileWalkthroughsOutcome } from "../map/walkthroughs";
import type { CommandHandler } from "./registry";

export interface ReadPlanParams { paths: RunPaths }
export interface PlanContext { routeMap: RouteMap; run: RunRecord; profiles: ProfilesDocument }
export async function readPlanContext({ paths }: ReadPlanParams): Promise<PlanContext> {
  const [routes, record, profiles] = await Promise.all([
    readFile(paths.routesJson, "utf8"), readFile(paths.runJson, "utf8"), readFile(paths.profilesJson, "utf8"),
  ]);
  const run = RunRecordSchema.parse(JSON.parse(record));
  if (run.config.runId !== paths.runId) throw new Error("Run artifact does not match requested run id");
  return { routeMap: RouteMapSchema.parse(JSON.parse(routes)), run, profiles: ProfilesDocumentSchema.parse(JSON.parse(profiles)) };
}

/** `diff.json` of a diff-scope run. */
async function readDiffSummary({ paths }: ReadPlanParams): Promise<DiffSummary> {
  return DiffSummarySchema.parse(JSON.parse(await readFile(join(paths.runFolder, "diff.json"), "utf8")));
}

interface ValidatedPlanArtifact { validation: PlanValidationResult; routeMap: RouteMap }
function validateAgainstContext({ input, context }: { input: unknown; context: PlanContext }): ValidatedPlanArtifact {
  return { routeMap: context.routeMap, validation: validateScenarioPlan({ input, routeMap: context.routeMap, config: context.run.config, profiles: context.profiles }) };
}

async function readValidatedPlan({ paths }: ReadPlanParams): Promise<ValidatedPlanArtifact> {
  const [input, context] = await Promise.all([readFile(paths.planJson, "utf8"), readPlanContext({ paths })]);
  return validateAgainstContext({ input: JSON.parse(input), context });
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

function optInProfilesOf({ repoPath }: RepoConfigParams): string[] {
  const read = readRepoConfig({ repoPath });
  return read.status === "ok" ? read.config.profiles ?? [] : [];
}

interface CompileWithDiffParams { paths: RunPaths; context: PlanContext }
async function compileWithDiff({ paths, context }: CompileWithDiffParams): Promise<CompileWalkthroughsOutcome> {
  const diff = context.run.config.scope.kind === "diff" ? await readDiffSummary({ paths }) : null;
  return compileWalkthroughs({
    repoPath: paths.repoPath,
    routeCount: context.routeMap.routes.length,
    config: context.run.config,
    diffFiles: diff?.changedFiles,
    keepMobile: diff?.touchesMobile === true,
    keepSlow: diff === null || diff.touchesNetwork === true,
    optInProfiles: optInProfilesOf({ repoPath: paths.repoPath }),
  });
}

/**
 * `plan compile`: hand-written tests -> `plan.json`, validated with the `plan validate` logic before anything is written.
 * Only in the mapping phase (routes.json exists, testing has not started), so a running plan is never replaced.
 * With `walkthroughs: true` the runnable steps of the fresh, validated walkthrough docs are appended as hand tests and
 * `walkthroughs.json` is written.
 */
export function createPlanCompileHandler(runs: RunManager): CommandHandler<"plan compile"> {
  return async (request) => {
    const location = runs.locateRun({ runId: request.runId });
    if (location === null) return { ok: false, error: { code: "unknown-run", message: `Unknown run ${request.runId}` } };
    let context: PlanContext;
    try {
      context = await readPlanContext({ paths: location.paths });
    } catch (error) {
      return { ok: false, error: { code: "invalid-plan-artifact", message: error instanceof Error ? error.message : String(error) } };
    }
    if (context.run.state.phase !== "mapping") {
      return { ok: false, error: { code: "wrong-phase", message: `plan compile runs in the mapping phase; the run is in ${context.run.state.phase}` } };
    }
    const walkthroughs = request.walkthroughs === true
      ? await compileWithDiff({ paths: location.paths, context })
      : null;
    if (walkthroughs !== null && !walkthroughs.ok) return { ok: false, error: { code: walkthroughs.code, message: walkthroughs.message } };
    const tests = walkthroughs === null ? request.tests : [...request.tests, ...walkthroughs.tests];
    const declared = withDeclaredRoutes({ routeMap: context.routeMap, paths: walkthroughs === null ? [] : walkthroughs.declaredPaths, appUrl: context.run.config.appUrl, pathApps: walkthroughs === null ? {} : walkthroughs.pathApps });
    const routedContext: PlanContext = { ...context, routeMap: declared.routeMap };
    const logins = loginAvailabilityOf({ repoPath: location.paths.repoPath });
    const compiled = compilePlan({ tests, routeMap: routedContext.routeMap, config: context.run.config, profiles: context.profiles, logins });
    if (!compiled.ok) return { ok: false, error: { code: compiled.code, message: compiled.message } };
    const { validation } = validateAgainstContext({ input: compiled.plan, context: routedContext });
    if (!validation.valid) return { ok: false, error: { code: "invalid-plan", message: validation.issues.join("; ") } };
    if (declared.declared.length > 0) writeJsonAtomic({ path: location.paths.routesJson, value: RouteMapSchema.parse(declared.routeMap) });
    writeJsonAtomic({ path: location.paths.planJson, value: validation.plan });
    // A recompile without walkthroughs must not leave an earlier snapshot behind for the report.
    if (walkthroughs === null) await rm(location.paths.walkthroughsJson, { force: true });
    else writeJsonAtomic({ path: location.paths.walkthroughsJson, value: walkthroughs.runFile });
    return {
      ok: true,
      result: {
        planPath: location.paths.planJson,
        executionKeys: validation.plan.executions.map((execution) => execution.executionKey),
        declaredRoutes: declared.declared,
        droppedTests: compiled.droppedTests,
        ...(walkthroughs === null || walkthroughs.droppedProfiles.length === 0 ? {} : { droppedProfiles: walkthroughs.droppedProfiles }),
        ...(walkthroughs === null || walkthroughs.keyMappings.length === 0 ? {} : { keyMappings: walkthroughs.keyMappings }),
        ...(walkthroughs === null || walkthroughs.skipped.length === 0 ? {} : { skippedWalkthroughs: walkthroughs.skipped }),
      },
    };
  };
}
