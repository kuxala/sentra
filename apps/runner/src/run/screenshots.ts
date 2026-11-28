import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { StepPurpose } from "@sentra/contracts";
import type { RunPaths } from "./run-folder";

export interface ScreenshotLocation {
  directory: string;
  /** File name without extension and without a collision suffix. */
  baseName: string;
}

export interface ResolveScreenshotParams {
  paths: RunPaths;
  /** Findings/screenshot key (e.g. FN-01-DB); null for crawl and calibration. */
  scenarioKey: string | null;
  purpose: StepPurpose;
  attemptId: string;
  stepIndex: number;
  bugId: string | undefined;
}

export type ResolveScreenshotResult = { ok: true; location: ScreenshotLocation } | { ok: false; reason: string };

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_");
}

function agentFolder({ paths, scenarioKey }: { paths: RunPaths; scenarioKey: string }): string | null {
  if (scenarioKey.startsWith("FN-")) {
    return paths.functionalDir;
  }
  if (scenarioKey.startsWith("CH-")) {
    return paths.chaosDir;
  }
  if (scenarioKey.startsWith("VS-")) {
    return paths.visualDir;
  }
  return null;
}

/**
 * Where a step's screenshot goes. Names carry the scenario key (qa-run-report naming rule), the purpose, the unique
 * attempt id and the step index, so a repro, verification or second attempt can never collide with initial evidence.
 *
 * - `test` and `triage` evidence of a scenario: the agent folder (`FN/`, `CH/`, `VS/`).
 * - `repro` evidence: `repro/`; `verify` evidence: `verify/` (distinct attempt paths, never the initial folder).
 * - Crawl and calibration evidence (no scenario key): `map/`, named by the page id (the attempt id), never a made-up scenario key.
 */
export function resolveScreenshotLocation({
  paths,
  scenarioKey,
  purpose,
  attemptId,
  stepIndex,
  bugId,
}: ResolveScreenshotParams): ResolveScreenshotResult {
  const step = `step${String(stepIndex).padStart(3, "0")}`;
  const attempt = safeSegment(attemptId);
  const bug = bugId === undefined ? "" : `-${safeSegment(bugId)}`;
  if (scenarioKey === null) {
    if (purpose === "map" || purpose === "calibration") {
      return { ok: true, location: { directory: paths.mapDir, baseName: `${attempt}-${purpose}-${step}` } };
    }
    if (purpose === "repro" || purpose === "verify") {
      const directory = purpose === "repro" ? paths.reproDir : paths.verifyDir;
      return { ok: true, location: { directory, baseName: `${attempt}${bug}-${purpose}-${step}` } };
    }
    return { ok: false, reason: `purpose ${purpose} needs a scenario key for its screenshot` };
  }
  const key = safeSegment(scenarioKey);
  const baseName = `${key}-${purpose}-${attempt}${bug}-${step}`;
  if (purpose === "repro") {
    return { ok: true, location: { directory: paths.reproDir, baseName } };
  }
  if (purpose === "verify") {
    return { ok: true, location: { directory: paths.verifyDir, baseName } };
  }
  const directory = agentFolder({ paths, scenarioKey });
  if (directory === null) {
    return { ok: false, reason: `scenario key ${scenarioKey} has no FN-/CH-/VS- prefix` };
  }
  return { ok: true, location: { directory, baseName } };
}

export interface WriteScreenshotParams {
  location: ScreenshotLocation;
  data: Buffer;
}

const MAX_COLLISION_SUFFIX = 99;

/**
 * Writes the PNG with exclusive create. An existing file is never overwritten; a collision gets a numeric suffix.
 * Returns the absolute path actually written.
 */
export async function writeScreenshotExclusive({ location, data }: WriteScreenshotParams): Promise<string> {
  await mkdir(location.directory, { recursive: true });
  for (let attempt = 0; attempt <= MAX_COLLISION_SUFFIX; attempt += 1) {
    const name = attempt === 0 ? `${location.baseName}.png` : `${location.baseName}-dup${attempt}.png`;
    const path = join(location.directory, name);
    try {
      await writeFile(path, data, { flag: "wx" });
      return path;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") {
        continue;
      }
      throw error;
    }
  }
  throw new Error(`could not find a free screenshot name for ${location.baseName}`);
}
