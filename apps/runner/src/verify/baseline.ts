import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { BaselineFileSchema, BaselineResultSchema, ProfilesDocumentSchema, ReproResultSchema, RouteMapSchema, ScenarioPlanSchema, TriageFileSchema } from "@sentra/contracts";
import type { BaselineResult, BaselineReuse, BugNote, ConditionEvent, PlanExecution, ReproResult, ReproTarget, RouteMap, ScenarioPlan, TriageFile } from "@sentra/contracts";
import type { StepExecutor } from "../browser/execute-step";
import type { SessionManager } from "../browser/session-manager";
import { parseBugNote } from "../counting/bug-notes";
import { DEFAULT_MAX_LIVE_INSTANCES, startRunInstance, stopAppInstance } from "../instances/app-instance";
import { createWorktree, removeDisposableWorktree } from "../instances/worktree";
import { validateScenarioPlan } from "../map/scenario-plan";
import { runRepro } from "../repro/run-repro";
import { readReproInputs, reproResultsPath } from "../repro/repro-inputs";
import { readReproResults } from "../repro/results-store";
import { hashReproModule } from "../repro/module-review";
import { readStepLog } from "../run/step-log";
import type { ActiveRunView, RunManager } from "../run/run-manager";
import { appendGateSpan, writeJsonAtomic } from "../run/run-folder";

export interface VerificationDeps { runs: RunManager; sessions: SessionManager; executor: StepExecutor; gate: VerificationGate }
export interface BaselineEvidenceSnapshot { stepHashes: Map<string, string>; screenshotHashes: Map<string, string> }

export interface ConcurrencyLimitParams { effectiveSlots: number }
/** Concurrent verifies (and baseline bugs) per run: each drives two targets, and the run caps live app instances. */
export function verifyConcurrencyLimit({ effectiveSlots }: ConcurrencyLimitParams): number {
  return Math.max(1, Math.min(Math.floor(effectiveSlots / 2), Math.floor(DEFAULT_MAX_LIVE_INSTANCES / 2)));
}

export type VerifySlotRefusal = "baseline-active" | "bug-active" | "limit-reached";
export type VerifySlotAttempt = { acquired: true } | { acquired: false; refusal: VerifySlotRefusal };
export interface VerifySlotKey { runId: string; bugId: string }
export interface VerifySlotParams extends VerifySlotKey { limit: number }
export interface WaitVerifySlotParams extends VerifySlotParams { signal: AbortSignal }
export interface VerifySlotRefusalParams { refusal: VerifySlotRefusal; limit: number }
interface VerifyWaiter { bugId: string; limit: number; grant: () => void; fail: (error: Error) => void }

export function verifySlotRefusalMessage({ refusal, limit }: VerifySlotRefusalParams): string {
  if (refusal === "baseline-active") return "Baseline check is active for this run; verify after it completes";
  if (refusal === "bug-active") return "This bug is already being verified";
  return `Verify concurrency limit reached (${limit} per run); retry after a verify finishes`;
}

/**
 * Per-daemon lock table. `baseline check` holds a run-level exclusive lock; each verify holds a lock keyed by run
 * and bug (through awaiting-scenarios), up to the run's concurrency limit. Different bugs verify concurrently; the
 * same bug twice, or a verify and a baseline check of one run, never overlap. The frozen checkpoint is written only
 * by `baseline check` and is read-only shared state afterwards.
 */
export class VerificationGate {
  private readonly baselineRuns = new Set<string>();
  private readonly verifying = new Map<string, Set<string>>();
  private readonly waiters = new Map<string, VerifyWaiter[]>();
  private readonly snapshots = new Map<string, FrozenInputs>();
  private readonly evidence = new Map<string, BaselineEvidenceSnapshot>();
  private readonly baselineHashes = new Map<string, string>();
  frozenEvidence(runId: string): BaselineEvidenceSnapshot | undefined { return this.evidence.get(runId); }
  freezeEvidence(runId: string, evidence: BaselineEvidenceSnapshot): void { this.evidence.set(runId, evidence); }
  baselineHash(runId: string): string | undefined { return this.baselineHashes.get(runId); }
  freezeBaselineHash(runId: string, hash: string): void { this.baselineHashes.set(runId, hash); }
  remember(runId: string, inputs: FrozenInputs): void { this.snapshots.set(runId, inputs); }
  frozen(runId: string): FrozenInputs | undefined { return this.snapshots.get(runId); }

  acquireBaseline(runId: string): boolean {
    if (this.baselineRuns.has(runId) || (this.verifying.get(runId)?.size ?? 0) > 0) return false;
    this.baselineRuns.add(runId);
    return true;
  }
  releaseBaseline(runId: string): void {
    this.baselineRuns.delete(runId);
    this.pump(runId);
  }

  private refusal({ runId, bugId, limit }: VerifySlotParams): VerifySlotRefusal | null {
    if (this.baselineRuns.has(runId)) return "baseline-active";
    const active = this.verifying.get(runId);
    if (active?.has(bugId) === true) return "bug-active";
    return (active?.size ?? 0) >= limit ? "limit-reached" : null;
  }
  private take({ runId, bugId }: VerifySlotKey): void {
    const active = this.verifying.get(runId) ?? new Set<string>();
    active.add(bugId);
    this.verifying.set(runId, active);
  }

  /** Immediate: queued waiters keep their FIFO place, so a newcomer is refused while anyone waits. */
  tryAcquireVerify(params: VerifySlotParams): VerifySlotAttempt {
    const refusal = this.refusal(params) ?? ((this.waiters.get(params.runId)?.length ?? 0) > 0 ? "limit-reached" : null);
    if (refusal !== null) return { acquired: false, refusal };
    this.take(params);
    return { acquired: true };
  }

  /** Waits FIFO only for the concurrency limit; a running baseline check or the same bug is refused at once. */
  waitForVerify(params: WaitVerifySlotParams): Promise<void> {
    const attempt = this.tryAcquireVerify(params);
    if (attempt.acquired) return Promise.resolve();
    if (attempt.refusal !== "limit-reached") return Promise.reject(new Error(verifySlotRefusalMessage({ refusal: attempt.refusal, limit: params.limit })));
    if (params.signal.aborted) return Promise.reject(new Error("Run stopped while waiting for a verify slot"));
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        this.waiters.set(params.runId, (this.waiters.get(params.runId) ?? []).filter((entry) => entry !== waiter));
        reject(new Error("Run stopped while waiting for a verify slot"));
        this.pump(params.runId);
      };
      const waiter: VerifyWaiter = {
        bugId: params.bugId,
        limit: params.limit,
        grant: () => { params.signal.removeEventListener("abort", onAbort); resolve(); },
        fail: (error) => { params.signal.removeEventListener("abort", onAbort); reject(error); },
      };
      params.signal.addEventListener("abort", onAbort, { once: true });
      this.waiters.set(params.runId, [...(this.waiters.get(params.runId) ?? []), waiter]);
    });
  }

  releaseVerify({ runId, bugId }: VerifySlotKey): void {
    const active = this.verifying.get(runId);
    active?.delete(bugId);
    if (active?.size === 0) this.verifying.delete(runId);
    this.pump(runId);
  }

  private pump(runId: string): void {
    const queue = this.waiters.get(runId) ?? [];
    while (queue.length > 0) {
      const head = queue[0];
      if (head === undefined) break;
      const refusal = this.refusal({ runId, bugId: head.bugId, limit: head.limit });
      if (refusal === "limit-reached" || refusal === "baseline-active") break;
      queue.shift();
      if (refusal === "bug-active") head.fail(new Error(verifySlotRefusalMessage({ refusal, limit: head.limit })));
      else { this.take({ runId, bugId: head.bugId }); head.grant(); }
    }
    if (queue.length === 0) this.waiters.delete(runId);
    else this.waiters.set(runId, queue);
  }
}

/**
 * Repro attempt ids are allocated per bug and side from `repro/results.jsonl` with an await in between, so two
 * attempts of the same bug (its own verify and another bug's verify replaying it) are serialized here.
 * Attempts of different bugs still run concurrently.
 */
const reproAttemptChains = new Map<string, Promise<unknown>>();
interface SerializedAttemptParams<Result> { key: string; task: () => Promise<Result> }
function serializedAttempt<Result>({ key, task }: SerializedAttemptParams<Result>): Promise<Result> {
  const previous = reproAttemptChains.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  const settled = next.catch(() => undefined);
  reproAttemptChains.set(key, settled);
  void settled.then(() => { if (reproAttemptChains.get(key) === settled) reproAttemptChains.delete(key); });
  return next;
}

interface PoolParams<Item> { items: Item[]; limit: number; task: (item: Item) => Promise<void> }
/** Runs `task` over `items` with at most `limit` in flight, starting them in order. */
export async function runWithLimit<Item>({ items, limit, task }: PoolParams<Item>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item !== undefined) await task(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}
export interface FrozenInputs {
  plan: ScenarioPlan;
  routeMap: RouteMap;
  triage: TriageFile;
  planHash: string;
  artifactHashes: Map<string, string>;
  reproHashes: Map<string, string>;
  notes: Map<string, NoteFile>;
}
export interface NoteFile { path: string; note: BugNote }
export interface AttemptParams {
  run: ActiveRunView; sessions: SessionManager; executor: StepExecutor;
  bugId: string; target: ReproTarget; worktreePath?: string;
}
export interface AttemptCheckParams { attempt: ReproResult; execution: PlanExecution; bugId: string; reproHash: string; target: ReproTarget; signature: string }

export function contentHash(bytes: string | Buffer): string { return createHash("sha256").update(bytes).digest("hex"); }
export async function fileHash(path: string): Promise<string> { return contentHash(await readFile(path)); }
export function sameData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((entry: unknown, index) => sameData(entry, right[index]));
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  const a = Object.entries(left).sort(([x], [y]) => x.localeCompare(y));
  const b = Object.entries(right).sort(([x], [y]) => x.localeCompare(y));
  return a.length === b.length && a.every(([key, value], index) => key === b[index]?.[0] && sameData(value, b[index]?.[1]));
}

/** All artifact bytes used for eligibility/verification are immutable for the batch. */
export async function freezeInputs(run: ActiveRunView): Promise<FrozenInputs> {
  const paths = [run.paths.planJson, run.paths.routesJson, run.paths.triageJson, run.paths.profilesJson];
  const texts = await Promise.all(paths.map((path) => readFile(path, "utf8")));
  const artifactHashes = new Map(paths.map((path, index) => [path, contentHash(texts[index] ?? "")]));
  const plan = ScenarioPlanSchema.parse(JSON.parse(texts[0] ?? ""));
  const routeMap = RouteMapSchema.parse(JSON.parse(texts[1] ?? ""));
  const triage = TriageFileSchema.parse(JSON.parse(texts[2] ?? ""));
  const profiles = ProfilesDocumentSchema.parse(JSON.parse(texts[3] ?? ""));
  if ([plan.runId, routeMap.runId, triage.runId, profiles.runId].some((id) => id !== run.config.runId)) throw new Error("Verification inputs do not identify this run");
  const validation = validateScenarioPlan({ input: plan, routeMap, config: run.config, profiles });
  if (!validation.valid) throw new Error(`Invalid frozen plan: ${validation.issues.join("; ")}`);
  const notes = new Map<string, NoteFile>();
  for (const name of (await readdir(run.paths.bugsDir)).filter((name) => name.endsWith(".md")).sort()) {
    const path = join(run.paths.bugsDir, name);
    const text = await readFile(path, "utf8");
    const parsed = parseBugNote({ text });
    if (parsed.kind !== "bug") throw new Error(`Invalid bug note ${name}`);
    if (notes.has(parsed.frontmatter.id)) throw new Error(`Duplicate bug note ${parsed.frontmatter.id}`);
    notes.set(parsed.frontmatter.id, { path, note: { frontmatter: parsed.frontmatter, body: parsed.body } });
    // Status is updated by verification; freeze semantic bug identity rather than mutable status text.
    artifactHashes.set(path, contentHash(JSON.stringify({ ...parsed.frontmatter, status: "open", body: parsed.body })));
  }
  for (const [bugId, file] of notes) {
    const confirmed = triage.results.filter((entry) => entry.outcome === "confirmed" && entry.bugId === bugId);
    if (confirmed.length === 0 || confirmed.some((entry) => entry.defectSignature !== file.note.body.defectSignature)) throw new Error(`Bug note/triage defect identity differs: ${bugId}`);
    if (file.note.frontmatter.scenarioRefs.some((key) => !plan.executions.some((execution) => execution.executionKey === key))) throw new Error(`Bug note references a missing execution: ${bugId}`);
  }
  const reproHashes = new Map<string, string>();
  for (const name of (await readdir(run.paths.reproDir)).filter((name) => /^SN-[1-9]\d*\.mjs$/.test(name)).sort()) reproHashes.set(name.slice(0, -4), hashReproModule({ bytes: await readFile(join(run.paths.reproDir, name)) }));
  return { plan, routeMap, triage, notes, artifactHashes, reproHashes, planHash: artifactHashes.get(run.paths.planJson) ?? "" };
}
export async function inputDriftReasons(run: ActiveRunView, frozen: FrozenInputs): Promise<string[]> {
  try {
    const current = await freezeInputs(run);
    return [
      ...(!sameData([...current.artifactHashes], [...frozen.artifactHashes]) ? ["Plan/profile/route/triage/bug artifacts changed during checking"] : []),
      ...(!sameData([...current.reproHashes], [...frozen.reproHashes]) ? ["Authored repro inventory or bytes changed during checking"] : []),
    ];
  } catch (error) { return [`Frozen artifacts unavailable: ${String(error)}`]; }
}

export interface ConditionCheckParams { events: ConditionEvent[]; execution: PlanExecution; attemptId: string; executionKey?: string }
export function conditionEvidenceIssues({ events, execution, attemptId, executionKey }: ConditionCheckParams): string[] {
  const issues: string[] = [];
  const { profile } = execution;
  if (events.some((event) => event.attemptId !== attemptId || event.profileHash !== profile.resolvedHash || (executionKey !== undefined && event.executionKey !== executionKey) || event.condition === "unshaped-page" || event.cleanup === "failed" || event.cleanup === "pending")) issues.push("Condition identity, cleanup or page shaping evidence is invalid");
  const requirements = [
    ...(profile.network.mode === "throttled" ? [{ kind: "network-throttle", trigger: null }] : []),
    ...(profile.network.mode === "scheduled-offline" ? [{ kind: "network-offline", trigger: profile.network.trigger }] : []),
    ...(profile.cpuSlowdownRate !== null ? [{ kind: "cpu-slowdown", trigger: null }] : []),
    ...(profile.user.kind !== "normal" ? [{ kind: "user-action", trigger: profile.user.trigger }] : []),
  ];
  for (const requirement of requirements) if (!events.some((event) => event.condition === requirement.kind && event.firedAt !== null && event.cleanup === "restored" && (requirement.trigger === null || sameData(event.trigger, requirement.trigger)))) issues.push(`Missing applied/restored ${requirement.kind} evidence`);
  for (const rule of profile.apiRules) {
    const kind = rule.fault.kind === "delay" ? "api-delay" : rule.fault.kind === "application-timeout" ? "api-timeout" : "api-http-error";
    if (!events.some((event) => event.condition === kind && event.firedAt !== null && event.cleanup === "restored" && sameData(event.trigger, rule.trigger) && sameData(event.requestMatch, rule.match))) issues.push(`Missing fired/restored API rule ${rule.id}`);
  }
  if (events.some((event) => event.origin === "expected-injection" && event.firedAt === null && event.cleanup !== "not-required")) issues.push("Expected condition never fired");
  return issues;
}

export function attemptEvidenceIssues({ attempt, execution, bugId, reproHash, target, signature }: AttemptCheckParams): string[] {
  const parsed = ReproResultSchema.safeParse(attempt);
  if (!parsed.success) return ["Repro result fails contract validation"];
  const issues: string[] = [];
  if (!["bug-present", "bug-absent"].includes(attempt.outcome) || attempt.executionErrorReason !== null) issues.push(`Invalid repro outcome ${attempt.outcome}`);
  if (attempt.bugId !== bugId || attempt.target !== target || attempt.reproHash !== reproHash || attempt.engine !== execution.engine || !sameData(attempt.profile, { id: execution.profile.id, revision: execution.profile.revision, resolvedHash: execution.profile.resolvedHash })) issues.push("Repro bug/side/hash/engine/profile mismatch");
  if (attempt.defectSignature !== signature || attempt.expectedObservation === null) issues.push("Missing/mismatched defect signature or expected observation");
  if (!sameData(attempt.faultSelectors, execution.profile.apiRules.map((rule) => rule.match))) issues.push("Fault selectors differ from frozen profile");
  if (execution.fixture.required && (attempt.fixture === null || attempt.fixture.fixtureId !== execution.fixture.fixtureId || attempt.fixture.stateSeed !== execution.fixture.stateSeed)) issues.push("Missing/mismatched fixture identity");
  if (!execution.fixture.required && attempt.fixture !== null) issues.push("Unexpected fixture identity");
  issues.push(...conditionEvidenceIssues({ events: attempt.firedConditions, execution, attemptId: attempt.attemptId }));
  return issues;
}

export interface ReproStepEvidenceParams { run: ActiveRunView; attempt: ReproResult; execution: PlanExecution; expectedOrigin?: string }
export async function requireReproStepEvidence({ run, attempt, execution, expectedOrigin }: ReproStepEvidenceParams): Promise<void> {
  const steps = (await readStepLog({ path: run.paths.stepsJsonl })).filter((entry) => entry.attemptId === attempt.attemptId && entry.bugId === attempt.bugId && entry.inRepro);
  if (steps.length === 0 || new Set(steps.map((entry) => entry.sessionId)).size !== 1) throw new Error("Missing independent repro step evidence");
  const root = await realpath(run.paths.runFolder);
  for (const [index, entry] of steps.entries()) {
    if (entry.stepIndex !== index || entry.runId !== run.config.runId || entry.targetInstance !== attempt.target || entry.engine !== execution.engine || !sameData(entry.profile, attempt.profile) || entry.errorText !== null || !sameData(entry.viewport, execution.profile.screen.viewport)) throw new Error("Repro step identity, settings or action evidence is invalid");
    if (expectedOrigin !== undefined && new URL(entry.transportUrl).origin !== expectedOrigin) throw new Error("Repro transport does not match owned instance");
    for (const axis of ["screen", "network", "api", "cpu", "cache"] as const) if (!entry.conditions.some((condition) => condition.axis === axis && condition.applied !== null && condition.status !== "armed" && condition.status !== "not-applied")) throw new Error(`Missing applied repro ${axis} evidence`);
    if (entry.screenshot.status !== "captured") throw new Error("Repro screenshot capture failed");
    const path = await realpath(entry.screenshot.path);
    const local = relative(root, path);
    if (isAbsolute(local) || local === ".." || local.startsWith(`..${sep}`)) throw new Error("Repro screenshot is outside owned evidence");
    if ((await readFile(path)).length === 0) throw new Error("Repro screenshot is empty");
  }
  if (!steps.at(-1)?.conditions.some((condition) => condition.axis === "user" && condition.applied !== null && condition.status !== "armed" && condition.status !== "not-applied")) throw new Error("Repro user behavior was not applied");
}

/** The attempt's owned app instance could not be stopped safely; its worktree must not be removed. */
export class InstanceCleanupError extends Error {}

/** Per-attempt fixture identity must be fresh (unique reset id) yet share fixtureId and seed. */
export function attemptFixtureIssues({ attempts }: { attempts: ReproResult[] }): string[] {
  const fixtures = attempts.flatMap((attempt) => attempt.fixture === null ? [] : [attempt.fixture]);
  if (fixtures.length === 0) return [];
  const first = fixtures[0];
  if (fixtures.length !== attempts.length || new Set(fixtures.map((fixture) => fixture.resetId)).size !== fixtures.length || fixtures.some((fixture) => fixture.fixtureId !== first?.fixtureId || fixture.stateSeed !== first?.stateSeed)) return ["Missing or reused fixture reset/seed identity across attempts"];
  return [];
}

/** Worktree-side repros get a new owned server/seed per attempt; dev uses P7's disposable setup. */
export function executeFreshRepro(params: AttemptParams): Promise<ReproResult> {
  return serializedAttempt({ key: `${params.run.config.runId}/${params.bugId}`, task: () => executeFreshReproAttempt(params) });
}

async function executeFreshReproAttempt({ run, sessions, executor, bugId, target, worktreePath }: AttemptParams): Promise<ReproResult> {
  const read = readReproInputs({ paths: run.paths, bugId });
  if (!read.ok) throw new Error(read.error.message);
  const execution = read.inputs.execution;
  if (target === "dev") {
    const outcome = await runRepro({ run, sessions, executor, bugId, target, baseUrl: undefined, purpose: "repro" });
    if (!outcome.ok) throw new Error(outcome.error.message);
    await requireReproStepEvidence({ run, attempt: outcome.result, execution });
    return outcome.result;
  }
  if (worktreePath === undefined) throw new Error("Worktree repro needs an owned worktree path");
  const attemptId = `v-${bugId}-${randomUUID().slice(0, 8)}`;
  const started = await startRunInstance({ view: run, worktreePath, role: "fixture-attempt", label: attemptId, bugId, fixture: execution.fixture.required ? { attemptId, stateSeed: execution.fixture.stateSeed } : null });
  if (!started.ok) throw new Error(`Repro instance: ${started.reason}`);
  try {
    const outcome = await runRepro({ run, sessions, executor, bugId, target, baseUrl: started.handle.baseUrl, purpose: "verify" });
    if (!outcome.ok) throw new Error(outcome.error.message);
    if (execution.fixture.required) {
      const fixture = run.journal.snapshot().fixtureInstances.find((entry) => entry.id === started.handle.fixtureInstanceId);
      if (fixture === undefined || fixture.stateSeed !== execution.fixture.stateSeed || fixture.port !== started.handle.port) throw new Error("Owned fixture seed/instance identity unavailable");
    }
    await requireReproStepEvidence({ run, attempt: outcome.result, execution, expectedOrigin: new URL(started.handle.baseUrl).origin });
    return outcome.result;
  } finally {
    let stopFailure: string | null = null;
    try {
      const stopped = await stopAppInstance({ journal: run.journal, handle: started.handle, now: () => new Date() });
      if (!stopped.stopped) stopFailure = stopped.reason;
    } catch (error) { stopFailure = String(error); }
    if (stopFailure !== null) throw new InstanceCleanupError(`Repro instance cleanup failed: ${stopFailure}`);
  }
}

export interface BaselineCheckParams { runId: string; bugIds?: string[] }
export interface BaselineCheckOutcome { results: BaselineResult[]; reused: BaselineReuse[] }

interface ReusableDevAttemptsParams { run: ActiveRunView; bugId: string; execution: PlanExecution; reproHash: string; signature: string }
/**
 * The two dev attempts `repro check` already made can stand in for the baseline dev side when they are the bug's
 * latest two dev attempts and pass every check a fresh baseline dev attempt must pass: same repro hash, engine,
 * profile hash (triggers included), fault selectors, fixture identity and seed, bug-present with the frozen defect
 * signature, and complete owned step evidence. The caller has already checked that dev source has not drifted.
 */
async function reusableDevAttempts({ run, bugId, execution, reproHash, signature }: ReusableDevAttemptsParams): Promise<ReproResult[] | null> {
  let devAttempts: ReproResult[];
  try { devAttempts = (await readReproResults({ path: reproResultsPath({ paths: run.paths }) })).filter((attempt) => attempt.bugId === bugId && attempt.target === "dev"); }
  catch { return null; }
  const latest = devAttempts.slice(-2);
  if (latest.length !== 2 || new Set(latest.map((attempt) => attempt.attemptId)).size !== 2) return null;
  for (const attempt of latest) {
    if (attempt.outcome !== "bug-present" || attemptEvidenceIssues({ attempt, execution, bugId, reproHash, target: "dev", signature }).length > 0) return null;
    try { await requireReproStepEvidence({ run, attempt, execution }); }
    catch { return null; }
  }
  if (new Set(latest.map((attempt) => attempt.expectedObservation)).size !== 1 || attemptFixtureIssues({ attempts: latest }).length > 0) return null;
  return latest;
}

const bugNumber = (bugId: string): number => Number(bugId.slice(3));

export async function checkBaselines(params: BaselineCheckParams, deps: VerificationDeps): Promise<BaselineCheckOutcome> {
  if (!deps.gate.acquireBaseline(params.runId)) throw new Error("Baseline check or verification is already active for this run");
  try {
    const admission = deps.runs.admitWork({ runId: params.runId });
    if (!admission.ok) throw new Error(admission.error.message);
    const run = deps.runs.activeRunView({ runId: params.runId });
    if (run === null) throw new Error("Run is not active");
    if (existsSync(run.paths.baselineJson) && run.journal.snapshot().worktrees.some((entry) => entry.kind === "fix")) throw new Error("Cannot replace the frozen baseline after fix worktrees exist");
    const frozen = await freezeInputs(run);
    const confirmed = [...new Set(frozen.triage.results.flatMap((entry) => entry.outcome === "confirmed" && entry.bugId !== undefined ? [entry.bugId] : []))];
    const wanted = params.bugIds ?? confirmed;
    if (wanted.some((id) => !confirmed.includes(id))) throw new Error("Requested bug is not confirmed in frozen triage");
    const prior = existsSync(run.paths.baselineJson) ? BaselineFileSchema.parse(JSON.parse(await readFile(run.paths.baselineJson, "utf8"))) : { runId: params.runId, results: [] };
    if (prior.runId !== params.runId) throw new Error("Baseline belongs to another run");
    const previousFreeze = deps.gate.frozen(params.runId);
    const inheritedStale = prior.results.length > 0 && (previousFreeze === undefined || (await inputDriftReasons(run, previousFreeze)).length > 0);
    const results = new Map(prior.results.map((result): [string, BaselineResult] => [result.bugId, inheritedStale ? { ...result, eligibility: { eligible: false, reason: "Previous eligibility batch lost its checkpoint or frozen inputs changed; rebaseline this bug" } } : result]));
    const reused: BaselineReuse[] = [];
    try {
      const bugIds = [...new Set(wanted)].sort((a, b) => bugNumber(a) - bugNumber(b));
      // Bugs run concurrently up to the verify limit; each bug's own attempts stay in order.
      await runWithLimit({
        items: bugIds,
        limit: verifyConcurrencyLimit({ effectiveSlots: run.scheduler.stats().effectiveSlots }),
        task: async (bugId) => {
          const gateStartedAt = new Date().toISOString();
          const checked = await checkOneBaseline({ run, deps, frozen, runId: params.runId, bugId });
          if (checked.reusedAttemptIds !== null) reused.push({ bugId, reusedAttemptIds: checked.reusedAttemptIds });
          results.set(bugId, checked.result);
          // Synchronous write: concurrent bugs never interleave baseline.json.
          writeJsonAtomic({ path: run.paths.baselineJson, value: BaselineFileSchema.parse({ runId: params.runId, results: [...results.values()].sort((a, b) => bugNumber(a.bugId) - bugNumber(b.bugId)) }) });
          appendGateSpan({ paths: run.paths, span: { bugId, gate: "baseline-check", startedAt: gateStartedAt, endedAt: new Date().toISOString(), browserExecutions: checked.result.devAttempts.length + checked.result.cleanHeadAttempts.length - (checked.reusedAttemptIds?.length ?? 0), outcome: checked.result.eligibility.eligible ? "eligible" : "ineligible" } });
        },
      });
    } finally {
      // baseline.json and the gate's frozen hashes must never diverge, even when a bug or the loop failed part-way.
      await refreshGate({ run, gate: deps.gate, runId: params.runId, frozen, results: [...results.values()] });
    }
    return {
      results: wanted.flatMap((id) => { const result = results.get(id); return result === undefined ? [] : [result]; }),
      reused: reused.sort((a, b) => bugNumber(a.bugId) - bugNumber(b.bugId)),
    };
  } finally { deps.gate.releaseBaseline(params.runId); }
}

interface CheckOneBaselineParams { run: ActiveRunView; deps: VerificationDeps; frozen: FrozenInputs; runId: string; bugId: string }
interface CheckedBaseline { result: BaselineResult; reusedAttemptIds: string[] | null }

async function checkOneBaseline({ run, deps, frozen, runId, bugId }: CheckOneBaselineParams): Promise<CheckedBaseline> {
  const confirmedTriage = frozen.triage.results.find((entry) => entry.outcome === "confirmed" && entry.bugId === bugId);
  if (confirmedTriage === undefined) throw new Error(`${bugId} has no confirmed triage record`);
  const reproHash = frozen.reproHashes.get(bugId) ?? "missing";
  const result: BaselineResult = { bugId, recordedCommit: run.config.commitSha, reproHash, planHash: frozen.planHash, engine: confirmedTriage.engine, profile: { id: confirmedTriage.profile.id, revision: confirmedTriage.profile.revision, resolvedHash: confirmedTriage.profile.resolvedHash }, devAttempts: [], cleanHeadAttempts: [], sourceFingerprint: run.config.sourceFingerprint.hash, eligibility: { eligible: false, reason: "Baseline checks incomplete" } };
  const reasons: string[] = [];
  let reusedAttemptIds: string[] | null = null;
  let worktreePath: string | null = null;
  let instanceLeaked = false;
  try {
    const inputs = readReproInputs({ paths: run.paths, bugId });
    if (!inputs.ok) throw new Error(inputs.error.message);
    const { execution, defectSignature } = inputs.inputs;
    result.engine = execution.engine;
    result.profile = { id: execution.profile.id, revision: execution.profile.revision, resolvedHash: execution.profile.resolvedHash };
    if (reproHash === "missing") throw new Error("No authored repro module");
    const drift = await deps.runs.checkSourceDrift({ runId });
    if (!drift.ok || drift.result.drifted) throw new Error("Developer source changed since preflight");
    const reusable = await reusableDevAttempts({ run, bugId, execution, reproHash, signature: defectSignature });
    if (reusable !== null) {
      result.devAttempts.push(...reusable);
      reusedAttemptIds = reusable.map((attempt) => attempt.attemptId);
    } else {
      const devPair = await Promise.all([0, 1].map(() => executeFreshRepro({ run, sessions: deps.sessions, executor: deps.executor, bugId, target: "dev" })));
      for (const attempt of devPair) {
        const issues = attemptEvidenceIssues({ attempt, execution, bugId, reproHash, target: "dev", signature: defectSignature });
        if (issues.length > 0) throw new Error(`${attempt.attemptId}: ${issues.join("; ")}`);
        result.devAttempts.push(attempt);
        if (attempt.outcome !== "bug-present") throw new Error("Dev defect is absent or unstable");
      }
    }
    const created = await createWorktree({ journal: run.journal, repoPath: run.config.repoPath, runId, name: `baseline-${bugId}-${randomUUID().slice(0, 8)}`, kind: "baseline-disposable", bugId, commitSha: run.config.commitSha, now: () => new Date() });
    if (!created.ok) throw new Error(created.reason);
    worktreePath = created.path;
    if (created.dependencies.status === "incompatible") throw new Error(`Dependencies incompatible: ${created.dependencies.reason}`);
    const cleanPath = created.path;
    const cleanPair = await Promise.all([0, 1].map(() => executeFreshRepro({ run, sessions: deps.sessions, executor: deps.executor, bugId, target: "worktree-before", worktreePath: cleanPath })));
    for (const attempt of cleanPair) {
      const issues = attemptEvidenceIssues({ attempt, execution, bugId, reproHash, target: "worktree-before", signature: defectSignature });
      if (issues.length > 0) throw new Error(`${attempt.attemptId}: ${issues.join("; ")}`);
      result.cleanHeadAttempts.push(attempt);
      if (attempt.outcome !== "bug-present") throw new Error("Dirty-only or unstable defect: not present on clean HEAD");
    }
    if (new Set([...result.devAttempts, ...result.cleanHeadAttempts].map((attempt) => attempt.attemptId)).size !== 4) throw new Error("Baseline attempts are not independent");
    if (new Set([...result.devAttempts, ...result.cleanHeadAttempts].map((attempt) => attempt.expectedObservation)).size !== 1) throw new Error("Expected observation differs across attempts");
    const fixtureIssues = attemptFixtureIssues({ attempts: [...result.devAttempts, ...result.cleanHeadAttempts] });
    if (fixtureIssues.length > 0) throw new Error(fixtureIssues.join("; "));
    reasons.push(...await inputDriftReasons(run, frozen));
    const finalDrift = await deps.runs.checkSourceDrift({ runId });
    if (!finalDrift.ok || finalDrift.result.drifted) reasons.push("Developer source drifted during baseline");
    if (!run.limits.admitWork().admitted) reasons.push("Run stopped/deadline exceeded");
  } catch (error) {
    if (error instanceof InstanceCleanupError) instanceLeaked = true;
    reasons.push(error instanceof Error ? error.message : String(error));
  } finally {
    if (worktreePath !== null) {
      if (instanceLeaked) reasons.push("Baseline worktree left journaled: its app instance could not be stopped safely");
      else {
        try {
          const removed = await removeDisposableWorktree({ journal: run.journal, repoPath: run.config.repoPath, runId, path: worktreePath });
          if (!removed.removed) reasons.push(`Baseline worktree cleanup failed: ${removed.reason}`);
        } catch (error) { reasons.push(`Baseline worktree cleanup failed: ${String(error)}`); }
      }
    }
  }
  try {
    reasons.push(...await inputDriftReasons(run, frozen));
    const sourceAfterCleanup = await deps.runs.checkSourceDrift({ runId });
    if (!sourceAfterCleanup.ok || sourceAfterCleanup.result.drifted) reasons.push("Developer source drifted before eligibility was frozen");
  } catch (error) { reasons.push(`Final baseline integrity check failed: ${String(error)}`); }
  result.eligibility = reasons.length === 0 ? { eligible: true } : { eligible: false, reason: [...new Set(reasons)].join("; ") };
  const parsed = BaselineResultSchema.safeParse(result);
  // A result that cannot satisfy the stricter schema keeps its place as an ineligible record without the attempts.
  const stored = parsed.success ? parsed.data : BaselineResultSchema.parse({ ...result, devAttempts: [], cleanHeadAttempts: [], eligibility: { eligible: false, reason: `${result.eligibility.eligible ? "Baseline result invalid" : result.eligibility.reason}; result does not fit the contract (${parsed.error.issues[0]?.message ?? "unknown"}); attempts remain in repro/results.jsonl` } });
  // Reuse is reported only when the reused attempts are part of an eligible record.
  return { result: stored, reusedAttemptIds: stored.eligibility.eligible ? reusedAttemptIds : null };
}

interface RefreshGateParams { run: ActiveRunView; gate: VerificationGate; runId: string; frozen: FrozenInputs; results: BaselineResult[] }
async function refreshGate({ run, gate, runId, frozen, results }: RefreshGateParams): Promise<void> {
  const allAttempts = new Set(results.flatMap((result) => [...result.devAttempts, ...result.cleanHeadAttempts].map((attempt) => `${result.bugId}/${attempt.attemptId}`)));
  const evidence: BaselineEvidenceSnapshot = { stepHashes: new Map(), screenshotHashes: new Map() };
  for (const entry of await readStepLog({ path: run.paths.stepsJsonl })) {
    if (!allAttempts.has(`${entry.bugId}/${entry.attemptId}`)) continue;
    evidence.stepHashes.set(`${entry.sessionId}:${entry.stepIndex}`, contentHash(JSON.stringify(entry)));
    if (entry.screenshot.status === "captured") evidence.screenshotHashes.set(entry.screenshot.path, await fileHash(entry.screenshot.path));
  }
  gate.freezeEvidence(runId, evidence);
  gate.remember(runId, frozen);
  if (existsSync(run.paths.baselineJson)) gate.freezeBaselineHash(runId, await fileHash(run.paths.baselineJson));
}
