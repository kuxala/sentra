import { existsSync, readFileSync } from "node:fs";
import { BaselineFileSchema } from "@sentra/contracts";
import type { BaselineResult, RunnerError, WorktreeDependencyStatus } from "@sentra/contracts";
import { findWorktreeEntry, createWorktree } from "../instances/worktree";
import { appendGateSpan } from "../run/run-folder";
import type { RunManager } from "../run/run-manager";
import type { CommandHandler } from "./registry";

type RunAccess = Pick<RunManager, "activeRunView" | "admitWork">;
type BaselineLookup = { ok: true; result: BaselineResult } | { ok: false; error: RunnerError };

function failure({ code, message }: { code: string; message: string }): { ok: false; error: RunnerError } {
  return { ok: false, error: { code, message } };
}

/** Reads B's frozen `baseline.json` and returns this bug's validated result. No eligibility is computed here. */
function readBaselineResult({ path, runId, bugId }: { path: string; runId: string; bugId: string }): BaselineLookup {
  if (!existsSync(path)) {
    return failure({ code: "baseline-not-available", message: "baseline.json does not exist; run `baseline check` first" });
  }
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return failure({ code: "baseline-invalid", message: "baseline.json is not valid JSON" });
  }
  const parsed = BaselineFileSchema.safeParse(json);
  if (!parsed.success) {
    return failure({ code: "baseline-invalid", message: `baseline.json does not match the contract: ${parsed.error.issues[0]?.message ?? "unknown"}` });
  }
  if (parsed.data.runId !== runId) {
    return failure({ code: "baseline-invalid", message: `baseline.json belongs to run ${parsed.data.runId}, not ${runId}` });
  }
  const result = parsed.data.results.find((candidate) => candidate.bugId === bugId);
  return result === undefined ? failure({ code: "bug-not-in-baseline", message: `${bugId} has no record in baseline.json` }) : { ok: true, result };
}

/**
 * `worktree create <bugId>`: one retained, detached fix worktree per ELIGIBLE bug, at the recorded commit. Consumes
 * B's baseline artifact and refuses anything not marked eligible; it never decides eligibility itself.
 */
export function createWorktreeCreateHandler(runs: RunAccess): CommandHandler<"worktree create"> {
  return async ({ runId, bugId }) => {
    const admission = runs.admitWork({ runId });
    if (!admission.ok) {
      return admission;
    }
    const view = runs.activeRunView({ runId });
    if (view === null) {
      return failure({ code: "run-not-available", message: `run ${runId} is not an active run of this runner` });
    }
    const baseline = readBaselineResult({ path: view.paths.baselineJson, runId, bugId });
    if (!baseline.ok) {
      return baseline;
    }
    if (!baseline.result.eligibility.eligible) {
      return failure({ code: "bug-ineligible", message: `${bugId} is not eligible for a fix worktree: ${baseline.result.eligibility.reason}` });
    }
    if (baseline.result.recordedCommit !== view.config.commitSha) {
      return failure({ code: "baseline-commit-mismatch", message: `baseline for ${bugId} was recorded at ${baseline.result.recordedCommit}, the run is at ${view.config.commitSha}` });
    }
    const existing = findWorktreeEntry({ journal: view.journal, bugId, kind: "fix" });
    if (existing !== undefined) {
      return { ok: true, result: { worktreePath: existing.path, bugId } };
    }
    const startedAt = new Date().toISOString();
    const created = await createWorktree({
      journal: view.journal,
      repoPath: view.paths.repoPath,
      runId,
      name: `fix-${bugId}`,
      kind: "fix",
      bugId,
      commitSha: view.config.commitSha,
      now: () => new Date(),
    });
    appendGateSpan({
      paths: view.paths,
      span: { bugId, gate: "worktree-create", startedAt, endedAt: new Date().toISOString(), browserExecutions: 0, outcome: created.ok ? "created" : created.code },
    });
    if (!created.ok) {
      return failure({ code: created.code, message: created.reason });
    }
    const dependencies: WorktreeDependencyStatus = created.dependencies.status === "incompatible"
      ? { status: "incompatible", linkCount: created.dependencies.links.length, reason: created.dependencies.reason }
      : { status: created.dependencies.status, linkCount: created.dependencies.links.length };
    return { ok: true, result: { worktreePath: created.path, bugId, dependencies } };
  };
}
