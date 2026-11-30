import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { StepLogEntrySchema, TriageFileSchema } from "@sentra/contracts";
import type { KnownBugRef, PlanExecution, RunnerRequest, StepLogEntry, TriageResult } from "@sentra/contracts";
import { NO_RETRY_ATTEMPT } from "../commands/triage";

const execFileAsync = promisify(execFile);
const MAX_EARLIER_RUNS = 20;

type TriageRecordRequest = Extract<RunnerRequest, { command: "triage record" }>;

export interface FailureSignatureParams {
  scenarioId: string;
  steps: StepLogEntry[];
  executionKey: string;
}

/** Scenario + failed expectation + normalised error of the first failing step of the first dev test attempt. */
export function failureSignature({ scenarioId, steps, executionKey }: FailureSignatureParams): string | null {
  const own = steps.filter((entry) => entry.executionKey === executionKey && entry.purpose === "test" && entry.targetInstance === "dev" && !entry.inRepro);
  const firstAttempt = own[0]?.attemptId;
  const failing = own.find((entry) => entry.attemptId === firstAttempt && (entry.expectationMet === false || entry.errorText !== null));
  if (failing === undefined) {
    return null;
  }
  const expectation = `${failing.instruction} ${JSON.stringify(failing.expectation ?? null)}`;
  return `${scenarioId} | ${expectation} | ${normaliseError({ text: failing.errorText ?? "expectation not met" })}`;
}

function normaliseError({ text }: { text: string }): string {
  return text
    .toLowerCase()
    .replace(/https?:\/\/[^\s/]+/g, "<origin>")
    .replace(/\b\d+(\.\d+)?\s*ms\b/g, "<ms>")
    .replace(/\b[0-9a-f]{8,}\b/g, "<id>")
    .replace(/\s+/g, " ")
    .trim();
}

export function readSteps({ path }: { path: string }): StepLogEntry[] {
  if (!existsSync(path)) {
    return [];
  }
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line) => {
      if (line.trim() === "") return [];
      const parsed = StepLogEntrySchema.safeParse(JSON.parse(line));
      return parsed.success ? [parsed.data] : [];
    });
}

interface EarlierBug {
  ref: KnownBugRef;
  executionKey: string;
}

interface PatchAppliedParams {
  repoPath: string;
  worktreePath: string;
}

/** True only when the earlier fix worktree's patch reverse-applies cleanly here (the developer applied it). */
async function patchApplied({ repoPath, worktreePath }: PatchAppliedParams): Promise<boolean> {
  if (!existsSync(worktreePath)) {
    return false;
  }
  try {
    const { stdout: patch } = await execFileAsync("git", ["diff", "HEAD"], { cwd: worktreePath, maxBuffer: 16 * 1024 * 1024 });
    if (patch.trim() === "") {
      return false;
    }
    const child = execFile("git", ["apply", "--check", "--reverse", "-"], { cwd: repoPath });
    const done = new Promise<boolean>((resolve) => child.on("close", (code) => resolve(code === 0)));
    child.stdin?.end(patch);
    return await done;
  } catch {
    return false;
  }
}

function noteStatus({ bugsDir, bugId }: { bugsDir: string; bugId: string }): string | null {
  if (!existsSync(bugsDir)) {
    return null;
  }
  for (const file of readdirSync(bugsDir).filter((name) => name.startsWith(`${bugId} `) && name.endsWith(".md"))) {
    return /^status: (\S+)$/m.exec(readFileSync(join(bugsDir, file), "utf8"))?.[1] ?? null;
  }
  return null;
}

interface EarlierBugsParams {
  repoPath: string;
  currentRunId: string;
}

/** Confirmed bugs of earlier runs whose patch is not applied to this tree, with their failure signatures. */
export async function earlierOpenBugs({ repoPath, currentRunId }: EarlierBugsParams): Promise<EarlierBug[]> {
  const runsDir = join(repoPath, ".sentra", "runs");
  if (!existsSync(runsDir)) {
    return [];
  }
  const runIds = readdirSync(runsDir)
    .filter((name) => name !== currentRunId && existsSync(join(runsDir, name, "triage.json")))
    .sort((left, right) => statSync(join(runsDir, right)).mtimeMs - statSync(join(runsDir, left)).mtimeMs)
    .slice(0, MAX_EARLIER_RUNS);
  const found: EarlierBug[] = [];
  const seen = new Set<string>();
  for (const runId of runIds) {
    const folder = join(runsDir, runId);
    const triage = TriageFileSchema.safeParse(JSON.parse(readFileSync(join(folder, "triage.json"), "utf8")));
    if (!triage.success) continue;
    const confirmed = triage.data.results.filter((result) => result.outcome === "confirmed" && result.bugId !== undefined);
    if (confirmed.length === 0) continue;
    const steps = readSteps({ path: join(folder, "steps.jsonl") });
    for (const result of confirmed) {
      const bugId = result.bugId ?? "";
      if (noteStatus({ bugsDir: join(folder, "bugs"), bugId }) === null) continue;
      if (await patchApplied({ repoPath, worktreePath: join(repoPath, ".sentra", "worktrees", runId, `fix-${bugId}`) })) continue;
      const signature = failureSignature({ scenarioId: result.scenarioId, steps, executionKey: result.executionKey });
      if (signature === null || seen.has(signature)) continue;
      seen.add(signature);
      found.push({ ref: { runId, bugId, signature }, executionKey: result.executionKey });
    }
  }
  return found;
}

interface KnownRequestParams {
  runId: string;
  execution: PlanExecution;
  observed: string;
  screenshotPath: string | null;
  known: KnownBugRef;
}

/** `triage record` for a failure that matches a known bug: no retry attempt, no bug note. */
export function knownTriageRequest({ runId, execution, observed, screenshotPath, known }: KnownRequestParams): TriageRecordRequest {
  const result: TriageResult = {
    runId,
    executionKey: execution.executionKey,
    scenarioId: execution.scenarioId,
    engine: execution.engine,
    profile: { id: execution.profile.id, revision: execution.profile.revision, resolvedHash: execution.profile.resolvedHash },
    conditionEvidence: [],
    initialObservation: { observed: observed === "" ? "FAIL" : observed.slice(0, 2000), screenshotPath },
    reason: `known bug, still present: ${known.bugId} of run ${known.runId}`,
    outcome: "known",
    retry: { attemptId: NO_RETRY_ATTEMPT, evidence: "retry skipped: known bug signature", screenshotPath: null, status: "fail" },
    defectSignature: known.signature.slice(0, 500),
    knownBug: known,
  };
  return { command: "triage record", runId, result };
}

