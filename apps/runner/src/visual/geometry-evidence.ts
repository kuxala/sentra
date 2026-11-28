import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ReproTarget } from "@sentra/contracts";

/**
 * Written only by `runVisualChecks` after its deterministic geometry step. P8 verification requires a matching row, so a
 * generic `step`/`scenario run` snapshot with the same instruction text is not geometry evidence.
 */
export interface GeometryEvidenceRecord {
  runId: string;
  executionKey: string;
  attemptId: string;
  sessionId: string;
  stepIndex: number;
  targetInstance: ReproTarget;
  targetOrigin: string;
  profileHash: string;
  viewportWidth: number;
  layoutWidth: number;
  issueCount: number;
}

export function geometryEvidencePath({ visualDir }: { visualDir: string }): string {
  return join(visualDir, "geometry-evidence.jsonl");
}

export function appendGeometryEvidence({ path, record }: { path: string; record: GeometryEvidenceRecord }): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(record)}\n`, "utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRecord({ value }: { value: unknown }): GeometryEvidenceRecord | null {
  if (!isRecord(value)) return null;
  const { runId, executionKey, attemptId, sessionId, stepIndex, targetInstance, targetOrigin, profileHash, viewportWidth, layoutWidth, issueCount } = value;
  if (typeof runId !== "string" || typeof executionKey !== "string" || typeof attemptId !== "string" || typeof sessionId !== "string" || typeof targetOrigin !== "string" || typeof profileHash !== "string") return null;
  if (typeof stepIndex !== "number" || typeof viewportWidth !== "number" || typeof layoutWidth !== "number" || typeof issueCount !== "number") return null;
  if (targetInstance !== "dev" && targetInstance !== "worktree-before" && targetInstance !== "worktree-after") return null;
  return { runId, executionKey, attemptId, sessionId, stepIndex, targetInstance, targetOrigin, profileHash, viewportWidth, layoutWidth, issueCount };
}

export function readGeometryEvidence({ path }: { path: string }): GeometryEvidenceRecord[] {
  if (!existsSync(path)) return [];
  const records: GeometryEvidenceRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed = parseRecord({ value: JSON.parse(line) });
      if (parsed !== null) records.push(parsed);
    } catch { /* a torn line is not evidence */ }
  }
  return records;
}
