import type { ConditionEvent, FixtureDeclaration, PlanExecution, ReproTarget, ScenarioAction, ScenarioOutcome } from "@sentra/contracts";
import { actionTimeoutForProfile, executionTimeoutForProfile } from "../run/limits";
import { releaseFixtureInstance, startFixtureInstance } from "../run/fixture-instances";
import type { FixtureInstanceHandle } from "../run/fixture-instances";
import type { ActiveRunView } from "../run/run-manager";
import type { SlotLease, SlotWorkClass } from "../run/scheduler";
import { SchedulerError } from "../run/scheduler";
import { runAutoCheck } from "./auto-check";
import type { StepExecutor, StepIdentity, StepScreenshotMode } from "./execute-step";
import { ensureLogin, LOGIN_FAILED } from "./login";
import { LOCAL_WRITE_DENIED, PUBLIC_WRITE_BLOCKED, targetPolicyOf } from "./network-policy";
import { assessProfile } from "./profiles";
import { appBaseUrlFor } from "./target-app";
import type { SessionManager } from "./session-manager";

/**
 * Deterministic execution of one planned scenario under its frozen profile: fresh context (signed in from the run's
 * saved login when the execution declares `as`), B's typed setup -> actions -> checks, one step-log line per action.
 * Initial testing captures a screenshot only at a checked step, the last step and a failure. No model call per action.
 * Each execution holds exactly one scheduler lease from before its context opens until after cleanup; the
 * step executor and every helper reuse it (no nested slot requests).
 */

export interface ExecuteScenarioParams {
  execution: PlanExecution;
  run: ActiveRunView;
  sessions: SessionManager;
  executor: StepExecutor;
  attemptId: string;
  targetInstance: ReproTarget;
  /** Where this execution's browser goes. For `dev` with a fixture requirement a run-owned instance is started instead. */
  targetBaseUrl: string;
  /** Step-log purpose; default `test`. */
  purpose?: "test" | "triage";
  now?: () => Date;
}

const NO_USAGE = { inputTokens: null, outputTokens: null, costUsd: null } as const;

type ScenarioOutcomeBody = Omit<ScenarioOutcome, "attemptId">;

function outcome({
  execution,
  status,
  observed,
  firedConditionIds = [],
  blockedReason = null,
  unshapedPageEventIds = [],
}: {
  execution: PlanExecution;
  status: ScenarioOutcome["status"];
  observed: string;
  firedConditionIds?: string[];
  blockedReason?: string | null;
  unshapedPageEventIds?: string[];
}): ScenarioOutcomeBody {
  return { executionKey: execution.executionKey, status, observed, firedConditionIds, blockedReason, unshapedPageEventIds };
}

function blocked({ execution, reason, firedConditionIds }: { execution: PlanExecution; reason: string; firedConditionIds?: string[] }): ScenarioOutcomeBody {
  return outcome({ execution, status: "BLOCKED", observed: `BLOCKED: ${reason}`, blockedReason: reason, ...(firedConditionIds === undefined ? {} : { firedConditionIds }) });
}

export function workClassFor({ execution }: { execution: PlanExecution }): SlotWorkClass {
  return execution.profile.id === "desktop-baseline" ? "baseline" : "adverse";
}

/** Overlap rule: a step followed by the profile's refresh/back-while-pending action must not wait out the pending request. */
function nextActionOverlaps({ execution, next }: { execution: PlanExecution; next: ScenarioAction | undefined }): boolean {
  if (next === undefined) {
    return false;
  }
  const { user } = execution.profile;
  return (user.kind === "refresh-while-pending" && next.kind === "reload") || (user.kind === "back-while-pending" && next.kind === "back");
}

interface PlannedStep {
  phase: "setup" | "action" | "check";
  action: ScenarioAction;
}

function plannedSteps({ execution }: { execution: PlanExecution }): PlannedStep[] {
  return [
    ...execution.setup.map((action): PlannedStep => ({ phase: "setup", action })),
    ...execution.actions.map((action): PlannedStep => ({ phase: "action", action })),
    ...execution.checks.map(
      (check): PlannedStep => ({ phase: "check", action: { kind: "check", instruction: check.description, expectation: check.expectation } }),
    ),
  ];
}

/** Evidence steps: an expect/check, the last step, a failure; replays (triage, verify) follow the same rule. */
function isEvidenceStep(step: PlannedStep): boolean {
  return step.action.kind === "check" || step.action.expectation !== undefined;
}

interface ScreenshotModeParams {
  step: PlannedStep;
  next: PlannedStep | undefined;
}

/** A check followed by another check sees the same page: only the last check of such a run keeps its screenshot. */
function screenshotModeFor({ step, next }: ScreenshotModeParams): StepScreenshotMode {
  if (next === undefined) {
    return "always";
  }
  if (step.action.kind === "check" && next.action.kind === "check") {
    return "on-failure";
  }
  if (isEvidenceStep(step)) {
    return "always";
  }
  return "on-failure";
}

function isExpectedInjection(event: ConditionEvent): boolean {
  return event.origin === "expected-injection";
}

export async function executeScenario(params: ExecuteScenarioParams): Promise<ScenarioOutcome> {
  return { ...(await executeScenarioAttempt(params)), attemptId: params.attemptId };
}

async function executeScenarioAttempt(params: ExecuteScenarioParams): Promise<ScenarioOutcomeBody> {
  const { execution, run, sessions, executor, attemptId, targetInstance } = params;
  const now = params.now ?? ((): Date => new Date());
  if (execution.support.status === "blocked") {
    return blocked({ execution, reason: execution.support.reason });
  }
  if (execution.support.status === "untested") {
    return outcome({ execution, status: "SKIPPED", observed: `SKIPPED: untested, ${execution.support.reason}` });
  }
  const fixtureRequired = execution.fixture.required;
  const runFixture = run.config.fixture;
  if (execution.fixture.required && (!runFixture.declared || runFixture.fixtureId !== execution.fixture.fixtureId)) {
    return blocked({ execution, reason: `execution needs disposable fixture ${execution.fixture.fixtureId}, which this run did not declare` });
  }
  // A real (non-fixture) app is read-only: mutations are only ever allowed on a run-owned fixture instance.
  const sessionFixture: FixtureDeclaration = fixtureRequired ? runFixture : { declared: false };
  const assessment = assessProfile({ profile: execution.profile, fixture: sessionFixture, targetMode: run.config.targetMode });
  if (assessment.status === "rejected") {
    return blocked({ execution, reason: `${assessment.code}: ${assessment.reason}` });
  }

  const target = appBaseUrlFor({ run, app: execution.app, targetInstance, baseUrl: params.targetBaseUrl });
  if (!target.ok) {
    return blocked({ execution, reason: target.reason });
  }
  if (execution.app !== undefined && fixtureRequired) {
    return blocked({ execution, reason: `app ${execution.app}: fixture instances serve the default app only` });
  }
  let storageStatePath: string | undefined;
  if (execution.as !== undefined) {
    const login = await ensureLogin({ run, sessions, role: execution.as, profile: execution.profile, baseUrl: target.baseUrl, targetInstance });
    if (!login.ok) {
      return blocked({ execution, reason: `${LOGIN_FAILED}: ${login.reason}` });
    }
    storageStatePath = login.storageStatePath;
  }

  const { limits } = run;
  const actionTimeoutMs = actionTimeoutForProfile({ profile: execution.profile, baseMs: Math.min(execution.timings.actionTimeoutMs, limits.limits.actionTimeoutMs) });
  let lease: SlotLease;
  try {
    lease = await run.scheduler.acquire({ workClass: workClassFor({ execution }), signal: limits.signal });
  } catch (error) {
    if (error instanceof SchedulerError) {
      return blocked({ execution, reason: `no browser slot: ${error.message}` });
    }
    throw error;
  }

  let instance: FixtureInstanceHandle | null = null;
  let sessionId: string | null = null;
  try {
    let baseUrl = target.baseUrl;
    if (fixtureRequired && targetInstance === "dev" && runFixture.declared) {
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
        return blocked({ execution, reason: `fixture instance did not start: ${started.reason}` });
      }
      instance = started.handle;
      baseUrl = started.handle.baseUrl;
    }

    const session = await sessions.open({
      runId: run.config.runId,
      attemptId,
      executionKey: execution.executionKey,
      targetInstance,
      baseUrl,
      profile: execution.profile,
      fixture: sessionFixture,
      ...targetPolicyOf(run.config),
      ...(storageStatePath === undefined ? {} : { storageStatePath }),
    });
    sessionId = session.sessionId;

    const identity: StepIdentity = {
      runId: run.config.runId,
      agent: execution.agent,
      scenarioId: execution.scenarioId,
      executionKey: execution.executionKey,
      scenarioKey: execution.executionKey,
      purpose: params.purpose ?? "test",
      attemptId,
      bugId: undefined,
      targetInstance,
      inRepro: false,
    };
    if (execution.autoCheck !== undefined) {
      return await runAutoCheck({ execution, session, executor, run, identity, actionTimeoutMs });
    }
    const steps = plannedSteps({ execution });
    const failures: string[] = [];
    let setupFailed = false;
    let navigationRefused = false;
    let publicWriteBlocked = false;
    let mutationDenied = false;
    let executedSteps = 0;
    const executionTimeoutMs = executionTimeoutForProfile({
      profile: execution.profile,
      baseMs: execution.timings.executionTimeoutMs,
      actionBaseMs: Math.min(execution.timings.actionTimeoutMs, limits.limits.actionTimeoutMs),
    });
    const deadlineAt = Date.now() + executionTimeoutMs;
    let stoppedBy: string | null = null;

    for (const [index, step] of steps.entries()) {
      if (limits.signal.aborted) {
        stoppedBy = "run stopped or its deadline passed";
        break;
      }
      if (Date.now() >= deadlineAt) {
        stoppedBy = `execution timeout of ${executionTimeoutMs} ms`;
        break;
      }
      const result = await executor.execute({
        session,
        paths: run.paths,
        identity,
        action: step.action,
        caller: { modelLabel: null, usage: { ...NO_USAGE } },
        actionTimeoutMs,
        canonicalBaseUrl: target.canonicalBaseUrl,
        settle: nextActionOverlaps({ execution, next: steps[index + 1]?.action }) ? "none" : "full",
        vision: { url: run.config.visionUrl ?? null, unavailableReason: run.config.visionUnavailableReason ?? null },
        screenshot: screenshotModeFor({ step, next: steps[index + 1] }),
      });
      executedSteps += 1;
      const { entry } = result;
      const label = `${step.phase} step ${entry.stepIndex} (${entry.actionKind}: ${entry.instruction})`;
      if (entry.blockedReason === PUBLIC_WRITE_BLOCKED) {
        publicWriteBlocked = true;
      }
      if (entry.errors.some((error) => !error.injected && error.text.startsWith("blocked by origin policy (mutation-not-allowed)"))) {
        mutationDenied = true;
      }
      if (entry.errorText?.startsWith("navigation refused") === true) {
        navigationRefused = true;
      }
      if (entry.errorText !== null) {
        failures.push(`${label}: ${entry.errorText}`);
        if (step.phase === "setup") {
          setupFailed = true;
          break;
        }
        if (step.phase === "action") {
          break;
        }
      } else if (entry.expectationMet === false) {
        failures.push(`${label}: expectation not met`);
        if (step.phase !== "check") {
          break;
        }
      }
    }

    const events = session.conditionEvents();
    const firedConditionIds = events.filter((event) => isExpectedInjection(event) && event.firedAt !== null).map((event) => event.id);
    const unshapedPageEventIds = events.filter((event) => event.condition === "unshaped-page").map((event) => event.id);
    const unfired = events.filter((event) => isExpectedInjection(event) && event.firedAt === null);

    if (stoppedBy !== null) {
      return blocked({ execution, reason: stoppedBy, firedConditionIds });
    }
    // A step that tried to write to the live site was stopped by policy. That is not a product failure,
    // so it outranks every expectation/setup check below.
    if (publicWriteBlocked) {
      return blocked({ execution, reason: PUBLIC_WRITE_BLOCKED, firedConditionIds });
    }
    if (unshapedPageEventIds.length > 0) {
      return outcome({
        execution,
        status: "BLOCKED",
        observed: "BLOCKED: an extra page opened during a shaped or CPU-slowed profile and was closed, so the profile no longer applied to it",
        firedConditionIds,
        blockedReason: "unshaped page during shaped/CPU profile",
        unshapedPageEventIds,
      });
    }
    if (navigationRefused) {
      return blocked({ execution, reason: `off-origin navigation refused: ${failures.join("; ")}`, firedConditionIds });
    }
    if (setupFailed) {
      return blocked({ execution, reason: `setup could not complete: ${failures.join("; ")}`, firedConditionIds });
    }
    if (unfired.length > 0) {
      return blocked({
        execution,
        reason: `injected condition did not fire, so the scenario cannot count as tested under it: ${unfired.map((event) => `${event.condition} ${event.id}`).join(", ")}`,
        firedConditionIds,
      });
    }
    // The runner denied a same-origin write (no fixture declared), so a later failure is untested, not a product defect.
    if (failures.length > 0 && mutationDenied) {
      return blocked({ execution, reason: `${LOCAL_WRITE_DENIED}: ${failures.join("; ")}`, firedConditionIds });
    }
    if (failures.length > 0) {
      return outcome({ execution, status: "FAIL", observed: `FAIL: ${failures.join("; ")}`, firedConditionIds });
    }
    return outcome({
      execution,
      status: "PASS",
      observed: `PASS: ${executedSteps} steps, ${execution.checks.length} checks met under profile ${execution.profile.id} r${execution.profile.revision}`,
      firedConditionIds,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return blocked({ execution, reason: `infrastructure error: ${reason ?? "unknown"}` });
  } finally {
    if (sessionId !== null) {
      await sessions.close(sessionId).catch(() => undefined);
    }
    if (instance !== null) {
      await releaseFixtureInstance({ journal: run.journal, handle: instance, now }).catch(() => undefined);
    }
    lease.release();
  }
}
