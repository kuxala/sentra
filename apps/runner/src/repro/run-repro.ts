import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ConditionEvent,
  FixtureDeclaration,
  FixtureIdentity,
  RelativeRequestMatch,
  ReproResult,
  ReproTarget,
  RunnerError,
  StepPurpose,
} from "@sentra/contracts";
import type { StepExecutor, StepIdentity } from "../browser/execute-step";
import type { ExecutionSummary } from "../browser/execution-session";
import { isLocalOrPrivateHost, targetPolicyOf } from "../browser/network-policy";
import { assessProfile } from "../browser/profiles";
import { redactText } from "../browser/redact";
import type { SessionManager } from "../browser/session-manager";
import { releaseFixtureInstance, startFixtureInstance } from "../run/fixture-instances";
import type { FixtureInstanceHandle } from "../run/fixture-instances";
import type { ActiveRunView } from "../run/run-manager";
import { appendGateSpan } from "../run/run-folder";
import { SchedulerError } from "../run/scheduler";
import type { SlotLease } from "../run/scheduler";
import { runReproChild } from "./child-session";
import type { ReproChildRun } from "./child-session";
import type { ReproInfo } from "./context";
import { decideOutcome } from "./decide-outcome";
import type { ChildEnd, Decision, EnvironmentEvidence } from "./decide-outcome";
import { describeViolations, hashReproModule, reviewReproModule } from "./module-review";
import { readReproInputs, reproResultsPath } from "./repro-inputs";
import type { ReproInputs } from "./repro-inputs";
import { appendReproResult, readUsedAttemptIds } from "./results-store";

export type ReproPurpose = Extract<StepPurpose, "repro" | "verify">;

export interface RunReproParams {
  run: ActiveRunView;
  sessions: SessionManager;
  executor: StepExecutor;
  bugId: string;
  target: ReproTarget;
  /** Required for the worktree targets (P8 instances). For `dev` it overrides the run-owned fixture instance. */
  baseUrl: string | undefined;
  purpose: ReproPurpose;
  attempts?: ReproAttemptState;
  now?: () => Date;
}

export type RunReproOutcome = { ok: true; result: ReproResult } | { ok: false; error: RunnerError };

const TARGET_LABEL: Record<ReproTarget, string> = { dev: "dev", "worktree-before": "before", "worktree-after": "after" };
const NO_USAGE = { inputTokens: null, outputTokens: null, costUsd: null } as const;

/** Attempt ids are `<bugId>-<dev|before|after>-a<n>`, continued from `results.jsonl` so a restarted daemon never reuses one. */
export class ReproAttemptState {
  private readonly last = new Map<string, number>();

  async next({ resultsPath, bugId, target }: { resultsPath: string; bugId: string; target: ReproTarget }): Promise<string> {
    const prefix = `${bugId}-${TARGET_LABEL[target]}-a`;
    const key = `${resultsPath}|${prefix}`;
    const used = (await readUsedAttemptIds({ path: resultsPath }))
      .filter((id) => id.startsWith(prefix))
      .map((id) => Number(id.slice(prefix.length)))
      .filter((n) => Number.isInteger(n));
    const next = Math.max(this.last.get(key) ?? 0, ...used, 0) + 1;
    this.last.set(key, next);
    return `${prefix}${next}`;
  }
}

const sharedAttempts = new ReproAttemptState();

function failure(code: string, message: string): { ok: false; error: RunnerError } {
  return { ok: false, error: { code, message } };
}

function selectorCovered({ selector, events }: { selector: RelativeRequestMatch; events: ConditionEvent[] }): boolean {
  return events.some(
    (event) =>
      event.firedAt !== null &&
      event.requestMatch !== null &&
      event.requestMatch.method === selector.method &&
      event.requestMatch.relativePath === selector.relativePath &&
      event.requestMatch.occurrence === selector.occurrence,
  );
}

function evidenceFrom({ summary, child, selectors }: { summary: ExecutionSummary | null; child: ReproChildRun; selectors: RelativeRequestMatch[] }): EnvironmentEvidence {
  const events = summary?.conditionEvents ?? [];
  return {
    infrastructureError: child.infrastructureError ?? (summary === null ? "session was already closed" : null),
    policyDenials: (summary?.policyDenials ?? []).map((denial) => `${denial.method} ${denial.url} (${denial.reason})`),
    navigationRefused: child.navigationRefused,
    failedAction: child.failedAction,
    unshapedPageEventIds: events.filter((event) => event.condition === "unshaped-page").map((event) => event.id),
    unfiredInjections: events
      .filter((event) => event.origin === "expected-injection" && event.firedAt === null)
      .map((event) => `${event.condition} ${event.id}`),
    uncoveredSelectors: selectors.filter((selector) => !selectorCovered({ selector, events })),
  };
}

const NO_EVIDENCE: EnvironmentEvidence = {
  infrastructureError: null,
  policyDenials: [],
  navigationRefused: null,
  failedAction: null,
  unshapedPageEventIds: [],
  unfiredInjections: [],
  uncoveredSelectors: [],
};

interface Assembly {
  inputs: ReproInputs;
  target: ReproTarget;
  baseUrl: string;
  attemptId: string;
  reproHash: string;
  startedAt: number;
  fixture: FixtureIdentity | null;
}

function assemble({
  assembly,
  decision,
  firedConditions,
  outputTail,
}: {
  assembly: Assembly;
  decision: Decision;
  firedConditions: ConditionEvent[];
  outputTail: string;
}): ReproResult {
  const { inputs } = assembly;
  const { profile } = inputs.execution;
  return {
    bugId: assembly.inputs.bugId,
    target: assembly.target,
    baseUrl: assembly.baseUrl,
    exitCode: decision.exitCode,
    outcome: decision.outcome,
    durationMs: Date.now() - assembly.startedAt,
    outputTail,
    attemptId: assembly.attemptId,
    reproHash: assembly.reproHash,
    engine: inputs.execution.engine,
    profile: { id: profile.id, revision: profile.revision, resolvedHash: profile.resolvedHash },
    faultSelectors: profile.apiRules.map((rule) => rule.match),
    firedConditions,
    fixture: assembly.fixture,
    defectSignature: decision.defectSignature,
    expectedObservation: decision.expectedObservation,
    completionMarker: decision.marker,
    setupState: decision.setupState,
    executionErrorReason: decision.executionErrorReason,
  };
}

function notExecuted({ outcome, reason }: { outcome: "blocked" | "script-error"; reason: string }): Decision {
  return {
    outcome,
    exitCode: null,
    marker: { status: "missing", reason },
    setupState: "failed",
    executionErrorReason: reason,
    defectSignature: null,
    expectedObservation: null,
  };
}

function errorMessage(error: unknown): string {
  return redactText(error instanceof Error ? (error.message.split("\n")[0] ?? error.name) : String(error));
}

/**
 * One repro attempt: review and hash the module, open a fresh session under the bug's frozen engine/profile, run the
 * module in a child process against runner-executed steps, map the evidence to one `ReproResult`, append it to
 * `repro/results.jsonl`. Command errors (missing triage/plan/module) are returned as `ok:false`; every attempt that
 * reaches a module hash yields a result line, including blocked and script-error ones.
 */
export async function runRepro(params: RunReproParams): Promise<RunReproOutcome> {
  const { run, sessions, executor, bugId, target, purpose } = params;
  const now = params.now ?? ((): Date => new Date());
  const attempts = params.attempts ?? sharedAttempts;
  const startedAt = Date.now();

  if (target !== "dev" && params.baseUrl === undefined) {
    return failure("invalid-request", `target ${target} needs --baseUrl (the P8 instance of that side)`);
  }
  if (params.baseUrl !== undefined && !isLocalOrPrivateHost(new URL(params.baseUrl).hostname)) {
    return failure("host-not-local", `${new URL(params.baseUrl).hostname} is not a loopback or private host`);
  }
  const read = readReproInputs({ paths: run.paths, bugId });
  if (!read.ok) {
    return read;
  }
  const { inputs } = read;
  const { execution } = inputs;
  const { profile } = execution;

  let bytes: Buffer;
  try {
    bytes = readFileSync(inputs.modulePath);
  } catch {
    return failure("repro-not-found", `no repro module at ${inputs.modulePath}`);
  }
  const reproHash = hashReproModule({ bytes });
  const resultsPath = reproResultsPath({ paths: run.paths });
  const attemptId = await attempts.next({ resultsPath, bugId, target });
  const runFixture = run.config.fixture;
  const fixtureRequired = execution.fixture.required;

  const assembly: Assembly = {
    inputs,
    target,
    baseUrl: params.baseUrl ?? run.config.appUrl,
    attemptId,
    reproHash,
    startedAt,
    fixture: null,
  };
  const persist = async ({ decision, firedConditions = [], outputTail = "" }: { decision: Decision; firedConditions?: ConditionEvent[]; outputTail?: string }): Promise<RunReproOutcome> => {
    const result = assemble({ assembly, decision, firedConditions, outputTail });
    await appendReproResult({ path: resultsPath, result });
    return { ok: true, result };
  };

  const review = reviewReproModule({ source: bytes.toString("utf8") });
  if (review.status === "rejected") {
    return persist({ decision: notExecuted({ outcome: "script-error", reason: `module rejected before execution: ${describeViolations({ violations: review.violations })}` }) });
  }
  if (profile.resolvedHash !== inputs.triageProfileHash) {
    return persist({ decision: notExecuted({ outcome: "blocked", reason: `profile ${profile.id} no longer has the hash recorded at triage; the frozen identity changed` }) });
  }
  if (fixtureRequired && (!runFixture.declared || runFixture.fixtureId !== execution.fixture.fixtureId)) {
    return persist({ decision: notExecuted({ outcome: "blocked", reason: `bug needs disposable fixture ${execution.fixture.fixtureId}, which this run did not declare` }) });
  }
  const sessionFixture: FixtureDeclaration = fixtureRequired ? runFixture : { declared: false };
  const assessment = assessProfile({ profile, fixture: sessionFixture });
  if (assessment.status === "rejected") {
    return persist({ decision: notExecuted({ outcome: "blocked", reason: `${assessment.code}: ${assessment.reason}` }) });
  }

  const { limits } = run;
  let lease: SlotLease;
  try {
    lease = await run.scheduler.acquire({ workClass: "general", signal: limits.signal, attemptId });
  } catch (error) {
    if (error instanceof SchedulerError) {
      return persist({ decision: notExecuted({ outcome: "blocked", reason: `no browser slot: ${error.message}` }) });
    }
    throw error;
  }

  let instance: FixtureInstanceHandle | null = null;
  let sessionId: string | null = null;
  let privateDirectory: string | null = null;
  try {
    let baseUrl = params.baseUrl ?? run.config.appUrl;
    if (fixtureRequired && runFixture.declared) {
      if (params.baseUrl === undefined) {
        const started = await startFixtureInstance({
          journal: run.journal,
          repoPath: run.config.repoPath,
          startCommand: run.config.startCommand,
          stateSeed: runFixture.stateSeed,
          attemptId,
          startupTimeoutMs: limits.limits.startupTimeoutMs,
          signal: limits.signal,
          now,
        });
        if (!started.ok) {
          return await persist({ decision: notExecuted({ outcome: "blocked", reason: `fixture instance did not start: ${started.reason}` }) });
        }
        instance = started.handle;
        baseUrl = started.handle.baseUrl;
        assembly.fixture = { fixtureId: execution.fixture.fixtureId, stateSeed: runFixture.stateSeed, resetId: started.handle.instanceId };
      } else {
        assembly.fixture = { fixtureId: execution.fixture.fixtureId, stateSeed: execution.fixture.stateSeed, resetId: `reset-${attemptId}` };
      }
    }
    assembly.baseUrl = baseUrl;

    let session;
    try {
      session = await sessions.open({ runId: run.config.runId, attemptId, executionKey: null, targetInstance: target, baseUrl, profile, fixture: sessionFixture, ...targetPolicyOf(run.config) });
    } catch (error) {
      return await persist({ decision: notExecuted({ outcome: "blocked", reason: `session could not open: ${errorMessage(error)}` }) });
    }
    sessionId = session.sessionId;

    privateDirectory = mkdtempSync(join(tmpdir(), "sentra-repro-"));
    const modulePath = join(privateDirectory, `${bugId}.mjs`);
    copyFileSync(inputs.modulePath, modulePath);
    // The executed copy must be the reviewed bytes.
    if (hashReproModule({ bytes: readFileSync(modulePath) }) !== reproHash) {
      return await persist({ decision: notExecuted({ outcome: "script-error", reason: "module changed between review and execution" }) });
    }

    const info: ReproInfo = {
      bugId,
      attemptId,
      targetInstance: target,
      purpose,
      engine: execution.engine,
      profileId: profile.id,
      profileHash: profile.resolvedHash,
      defectSignature: inputs.defectSignature,
    };
    const identity: StepIdentity = {
      runId: run.config.runId,
      agent: "runner",
      scenarioId: inputs.scenarioId,
      executionKey: null,
      scenarioKey: null,
      purpose,
      attemptId,
      bugId,
      targetInstance: target,
      inRepro: true,
    };
    const child = await runReproChild({
      modulePath,
      info,
      timeoutMs: limits.limits.reproTimeoutMs,
      signal: limits.signal,
      ownership: { journal: run.journal, processId: `repro-child-${attemptId}` },
      executeAction: (action) =>
        executor.execute({
          session,
          paths: run.paths,
          identity,
          action,
          caller: { modelLabel: null, usage: { ...NO_USAGE } },
          actionTimeoutMs: limits.limits.actionTimeoutMs,
          canonicalBaseUrl: run.config.appUrl,
          settle: "full",
        }),
    });

    const summary = await sessions.close(sessionId).catch(() => null);
    sessionId = null;
    const selectors = profile.apiRules.map((rule) => rule.match);
    const decision = decideOutcome({
      end: child.end,
      report: child.report,
      stepsExecuted: child.stepsExecuted,
      expectedSignature: inputs.defectSignature,
      evidence: evidenceFrom({ summary, child, selectors }),
    });
    const fired = (summary?.conditionEvents ?? []).filter((event) => event.firedAt !== null);
    return await persist({ decision, firedConditions: fired, outputTail: child.outputTail });
  } catch (error) {
    const end: ChildEnd = { kind: "cancelled", reason: "harness error" };
    const decision = decideOutcome({ end, report: { kind: "none" }, stepsExecuted: 0, expectedSignature: inputs.defectSignature, evidence: { ...NO_EVIDENCE, infrastructureError: errorMessage(error) } });
    return persist({ decision });
  } finally {
    if (sessionId !== null) {
      await sessions.close(sessionId).catch(() => undefined);
    }
    if (instance !== null) {
      await releaseFixtureInstance({ journal: run.journal, handle: instance, now }).catch(() => undefined);
    }
    if (privateDirectory !== null) {
      rmSync(privateDirectory, { recursive: true, force: true });
    }
    lease.release();
  }
}

export type ReproCheckVerdict = "reproduced" | "unstable" | "inconclusive";

export interface ReproCheckOutcomeValue {
  attempts: ReproResult[];
  verdict: ReproCheckVerdict;
}

export type ReproCheckOutcome = { ok: true; value: ReproCheckOutcomeValue } | { ok: false; error: RunnerError };

/** Verdict over fresh dev attempts. Only two identical bug-present results with one hash and signature reproduce. */
export function verdictFor({ attempts }: { attempts: ReproResult[] }): ReproCheckVerdict {
  const [first, second] = attempts;
  if (first === undefined || second === undefined) {
    return "inconclusive";
  }
  const valid = (result: ReproResult): boolean => result.outcome === "bug-present" || result.outcome === "bug-absent";
  if (!valid(first) || !valid(second) || first.reproHash !== second.reproHash) {
    return "inconclusive";
  }
  if (first.outcome === "bug-present" && second.outcome === "bug-present") {
    return first.defectSignature === second.defectSignature ? "reproduced" : "inconclusive";
  }
  return first.outcome !== second.outcome ? "unstable" : "inconclusive";
}

export type ReproCheckParams = Omit<RunReproParams, "target" | "baseUrl" | "purpose">;

/** `repro check`: two fresh dev attempts with identical setup. An error or block on the first ends the check as inconclusive. */
export async function checkRepro(params: ReproCheckParams): Promise<ReproCheckOutcome> {
  const startedAt = new Date().toISOString();
  const outcome = await runReproCheck(params);
  appendGateSpan({
    paths: params.run.paths,
    span: {
      bugId: params.bugId,
      gate: "repro-check",
      startedAt,
      endedAt: new Date().toISOString(),
      browserExecutions: outcome.ok ? outcome.value.attempts.length : 0,
      outcome: outcome.ok ? outcome.value.verdict : outcome.error.code,
    },
  });
  return outcome;
}

async function runReproCheck(params: ReproCheckParams): Promise<ReproCheckOutcome> {
  const attempts: ReproResult[] = [];
  for (let index = 0; index < 2; index += 1) {
    const outcome = await runRepro({ ...params, target: "dev", baseUrl: undefined, purpose: "repro" });
    if (!outcome.ok) {
      return outcome;
    }
    attempts.push(outcome.result);
    if (outcome.result.outcome === "script-error" || outcome.result.outcome === "blocked") {
      break;
    }
  }
  return { ok: true, value: { attempts, verdict: verdictFor({ attempts }) } };
}
