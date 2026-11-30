import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TriageFileSchema } from "@sentra/contracts";
import type { BugNoteFrontmatter, TriageResult } from "@sentra/contracts";
import { PRIORITY_BY_SEVERITY, bugNoteFileName, serializeBugNote } from "../counting/bug-notes";
import { loadSummary } from "../counting/load-summary";
import type { RunLocator } from "../counting/load-summary";
import { bugNumber } from "../counting/summary";
import { writeJsonAtomic } from "../run/run-folder";
import { readStepLog } from "../run/step-log";

/** Attempt id of a rule classification that needed no retry. */
export const NO_RETRY_ATTEMPT = "none";
import type { CommandHandler, HandlerOutcome, RequestFor, ResultFor } from "./registry";

type TriageRecordOutcome = HandlerOutcome<ResultFor<"triage record">>;

function fail({ code, message }: { code: string; message: string }): TriageRecordOutcome {
  return { ok: false, error: { code, message } };
}

/** Serialize read-modify-write per run so bug ids are assigned serially. */
const queues = new Map<string, Promise<unknown>>();

function serialized<Result>({ runId, task }: { runId: string; task: () => Promise<Result> }): Promise<Result> {
  const previous = queues.get(runId) ?? Promise.resolve();
  const next = previous.then(task, task);
  queues.set(runId, next.catch(() => undefined));
  return next;
}

function writeTextAtomic({ path, text }: { path: string; text: string }): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, "utf8");
  renameSync(temporary, path);
}

async function recordTriage({ locator, request }: { locator: RunLocator; request: RequestFor<"triage record"> }): Promise<TriageRecordOutcome> {
  const { result, bugNote } = request;
  if (result.runId !== request.runId) {
    return fail({ code: "invalid-request", message: `triage result is for run ${result.runId}, not ${request.runId}` });
  }
  const loaded = loadSummary({ locator, runId: request.runId });
  if (loaded.status === "failed") {
    return fail({ code: loaded.code, message: loaded.message });
  }
  const { summary, paths } = loaded;
  const { model } = summary;
  if (model.plan.status !== "ok") {
    return fail({ code: "plan-not-available", message: "plan.json is unavailable; nothing can be triaged" });
  }
  if (model.triage.status === "malformed") {
    return fail({ code: "triage-unreadable", message: `${model.triage.path}: ${model.triage.message}; refusing to overwrite` });
  }
  const existing: TriageResult[] = model.triage.status === "ok" ? model.triage.value.results : [];

  const execution = model.plan.value.executions.find((candidate) => candidate.executionKey === result.executionKey);
  if (execution === undefined) {
    return fail({ code: "unknown-execution", message: `${result.executionKey} is not an execution in plan.json` });
  }
  if (
    execution.scenarioId !== result.scenarioId ||
    execution.engine !== result.engine ||
    execution.profile.id !== result.profile.id ||
    execution.profile.revision !== result.profile.revision ||
    execution.profile.resolvedHash !== result.profile.resolvedHash
  ) {
    return fail({ code: "execution-mismatch", message: `scenario, engine or frozen profile of ${result.executionKey} differs from plan.json` });
  }
  const initial = summary.executions.find((candidate) => candidate.executionKey === result.executionKey);
  if (initial?.status !== "FAIL") {
    return fail({ code: "initial-not-failed", message: `${result.executionKey} has no initial FAIL row; only failed executions are triaged` });
  }
  if (existing.some((record) => record.executionKey === result.executionKey)) {
    return fail({ code: "already-triaged", message: `${result.executionKey} already has a triage record` });
  }
  // The retry is a reference to a recorded attempt (from `triage retry` or an agent-driven retry), never free text alone.
  const retryLogged = (await readStepLog({ path: paths.stepsJsonl }).catch(() => [])).some(
    (entry) => entry.attemptId === result.retry.attemptId && (entry.executionKey ?? entry.scenarioKey) === result.executionKey,
  );
  const noRetryNeeded = result.retry.attemptId === NO_RETRY_ATTEMPT && (result.outcome === "retired" || result.outcome === "known");
  if (!retryLogged && !noRetryNeeded) {
    return fail({ code: "retry-attempt-unknown", message: `retry attempt ${result.retry.attemptId} has no steps for ${result.executionKey} in steps.jsonl` });
  }

  // Retired (authoring error) is refused by the schema unless the retry also failed (`retry.status` "fail").
  if (result.outcome !== "confirmed") {
    if (bugNote !== undefined) {
      return fail({ code: "bug-note-not-allowed", message: `${result.outcome} observations get no bug note; they keep scenario ids only` });
    }
    return persist({ paths, runId: request.runId, results: [...existing, result], stored: result, bugNotePath: null });
  }

  if (result.bugId !== undefined) {
    return fail({ code: "invalid-request", message: "bug ids are assigned by the runner; omit bugId on a confirmed record" });
  }
  const duplicate = existing.find(
    (record) => record.outcome === "confirmed" && record.bugId !== undefined && record.defectSignature === result.defectSignature,
  );
  if (duplicate?.outcome === "confirmed" && duplicate.bugId !== undefined) {
    const stored: TriageResult = { ...result, bugId: duplicate.bugId };
    const note = summary.confirmed.find((bug) => bug.bugId === duplicate.bugId)?.note ?? null;
    if (note === null) {
      return fail({ code: "bug-note-missing", message: `the note of ${duplicate.bugId} is missing; cannot merge this duplicate` });
    }
    const profiles = [...note.body.profiles];
    if (!profiles.some((profile) => profile.resolvedHash === result.profile.resolvedHash && profile.id === result.profile.id)) {
      profiles.push(result.profile);
    }
    const merged = {
      frontmatter: { ...note.frontmatter, scenarioRefs: [...new Set([...note.frontmatter.scenarioRefs, result.executionKey])] },
      body: {
        ...note.body,
        profiles,
        screenshotPaths: [...new Set([...note.body.screenshotPaths, ...(bugNote?.screenshotPaths ?? [])])],
        faultEvidence: [...new Set([...note.body.faultEvidence, ...(bugNote?.faultEvidence ?? [])])],
      },
    };
    writeTextAtomic({ path: note.path, text: serializeBugNote(merged) });
    return persist({ paths, runId: request.runId, results: [...existing, stored], stored, bugNotePath: note.path });
  }

  if (bugNote === undefined) {
    return fail({ code: "bug-note-required", message: "a new confirmed defect needs bugNote (with severity and area)" });
  }
  if (bugNote.defectSignature !== result.defectSignature) {
    return fail({ code: "invalid-request", message: "bugNote defectSignature differs from the triage result" });
  }
  if (bugNote.agent !== execution.agent) {
    return fail({ code: "invalid-request", message: `bugNote agent ${bugNote.agent} differs from the executing agent ${execution.agent}` });
  }
  if (!bugNote.profiles.some((profile) => profile.id === result.profile.id && profile.resolvedHash === result.profile.resolvedHash)) {
    return fail({ code: "invalid-request", message: "bugNote profiles must include the profile the defect was confirmed on" });
  }
  const highestExisting = Math.max(
    0,
    ...existing.flatMap((record) => (record.outcome === "confirmed" && record.bugId !== undefined ? [bugNumber({ bugId: record.bugId })] : [])),
    ...(model.bugNotes.status === "ok" ? model.bugNotes.value.map((note) => bugNumber({ bugId: note.frontmatter.id })) : []),
  );
  const bugId = `SN-${highestExisting + 1}`;
  const { severity, area, ...body } = bugNote;
  const frontmatter: BugNoteFrontmatter = {
    id: bugId,
    severity,
    priority: PRIORITY_BY_SEVERITY[severity],
    status: "open",
    area,
    scenarioRefs: [result.executionKey],
  };
  const notePath = join(paths.bugsDir, bugNoteFileName({ id: bugId, title: body.title }));
  if (existsSync(notePath)) {
    return fail({ code: "bug-note-exists", message: `${notePath} already exists` });
  }
  const stored: TriageResult = { ...result, bugId };
  writeTextAtomic({ path: notePath, text: serializeBugNote({ frontmatter, body }) });
  return persist({ paths, runId: request.runId, results: [...existing, stored], stored, bugNotePath: notePath });
}

interface PersistParams {
  paths: { triageJson: string };
  runId: string;
  results: TriageResult[];
  stored: TriageResult;
  bugNotePath: string | null;
}

function persist({ paths, runId, results, stored, bugNotePath }: PersistParams): TriageRecordOutcome {
  const file = TriageFileSchema.safeParse({ runId, results });
  if (!file.success) {
    return fail({ code: "triage-invalid", message: file.error.issues[0]?.message ?? "triage.json would be invalid" });
  }
  writeJsonAtomic({ path: paths.triageJson, value: file.data });
  return { ok: true, result: { result: stored, bugNotePath } };
}

/**
 * `triage record`: validate against plan and initial findings, deduplicate confirmed defects by signature,
 * assign the next bug id serially, persist `triage.json` and the compatible bug note.
 */
export function createTriageRecordHandler(locator: RunLocator): CommandHandler<"triage record"> {
  return (request) => serialized({ runId: request.runId, task: () => recordTriage({ locator, request }) });
}
