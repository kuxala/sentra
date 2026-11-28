import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ScenarioPlanSchema, TriageFileSchema } from "@sentra/contracts";
import type { PlanExecution, RunnerError, TriageResult } from "@sentra/contracts";
import type { RunPaths } from "../run/run-folder";

/** Everything a repro attempt takes from the run folder, never from the module itself. */
export interface ReproInputs {
  bugId: string;
  /** The original confirmed execution: frozen engine, profile (with API rules and triggers) and fixture requirement. */
  execution: PlanExecution;
  /** Hash recorded by triage; must still equal the plan's profile hash. */
  triageProfileHash: string;
  /** The bug note's defect signature the module must report. */
  defectSignature: string;
  scenarioId: string;
  modulePath: string;
}

export type ReproInputsResult = { ok: true; inputs: ReproInputs } | { ok: false; error: RunnerError };

function failure(code: string, message: string): { ok: false; error: RunnerError } {
  return { ok: false, error: { code, message } };
}

type ConfirmedResult = Extract<TriageResult, { outcome: "confirmed" }>;

function isConfirmed(result: TriageResult): result is ConfirmedResult {
  return result.outcome === "confirmed";
}

export function reproModulePath({ paths, bugId }: { paths: RunPaths; bugId: string }): string {
  return join(paths.reproDir, `${bugId}.mjs`);
}

export function reproResultsPath({ paths }: { paths: RunPaths }): string {
  return join(paths.reproDir, "results.jsonl");
}

/**
 * Resolves a bug id to its original execution through `triage.json` (first confirmed record of the bug, which is the
 * original confirmation) and `plan.json`. Missing or malformed inputs are command errors, not repro results.
 */
export function readReproInputs({ paths, bugId }: { paths: RunPaths; bugId: string }): ReproInputsResult {
  let triageText: string;
  try {
    triageText = readFileSync(paths.triageJson, "utf8");
  } catch {
    return failure("triage-not-available", "triage.json does not exist; record triage results before reproducing");
  }
  const triage = TriageFileSchema.safeParse(JSON.parse(triageText));
  if (!triage.success) {
    return failure("triage-invalid", `triage.json does not match the contract: ${triage.error.issues[0]?.message ?? "unknown"}`);
  }
  const confirmed = triage.data.results.filter(isConfirmed).find((result) => result.bugId === bugId);
  if (confirmed === undefined) {
    return failure("bug-not-found", `${bugId} is not a confirmed bug in triage.json`);
  }
  let planText: string;
  try {
    planText = readFileSync(paths.planJson, "utf8");
  } catch {
    return failure("plan-not-available", "plan.json does not exist in the run folder");
  }
  const plan = ScenarioPlanSchema.safeParse(JSON.parse(planText));
  if (!plan.success) {
    return failure("plan-invalid", `plan.json does not match the contract: ${plan.error.issues[0]?.message ?? "unknown"}`);
  }
  const execution = plan.data.executions.find((candidate) => candidate.executionKey === confirmed.executionKey);
  if (execution === undefined) {
    return failure("unknown-execution-key", `${confirmed.executionKey} (bug ${bugId}) is not in plan.json`);
  }
  return {
    ok: true,
    inputs: {
      bugId,
      execution,
      triageProfileHash: confirmed.profile.resolvedHash,
      defectSignature: confirmed.defectSignature,
      scenarioId: confirmed.scenarioId,
      modulePath: reproModulePath({ paths, bugId }),
    },
  };
}
