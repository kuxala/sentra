import type { FixtureDeclaration, RunnerError, TargetMode } from "@sentra/contracts";
import { allowsTargetHost } from "@sentra/contracts";
import { ConditionNotAppliedError } from "../browser/execution-session";
import { FixtureRequiredError } from "../browser/api-faults";
import { ChannelUnavailableError, EngineUnavailableError, NoBrowserSlotError } from "../browser/pool";
import { assessProfile } from "../browser/profiles";
import type { SessionManager } from "../browser/session-manager";
import type { SlotLease } from "../run/scheduler";
import type { SessionRunAccess } from "../run/run-manager";
import type { CommandHandler } from "./registry";

function failure(code: string, message: string): { ok: false; error: RunnerError } {
  return { ok: false, error: { code, message } };
}

function mapOpenError(error: unknown): { ok: false; error: RunnerError } {
  if (error instanceof NoBrowserSlotError) {
    return failure("no-browser-slot", error.message);
  }
  if (error instanceof EngineUnavailableError) {
    return failure("engine-unsupported", error.message);
  }
  if (error instanceof ChannelUnavailableError) {
    return failure("channel-unavailable", error.message);
  }
  if (error instanceof ConditionNotAppliedError) {
    return failure("condition-not-applied", error.message);
  }
  if (error instanceof FixtureRequiredError) {
    return failure("fixture-required", error.message);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/Executable doesn't exist|browserType\.launch/i.test(message)) {
    return failure("browser-unavailable", "Chromium is not installed; run `npm run install:browsers -w @sentra/runner`");
  }
  return failure("session-open-failed", message);
}

/**
 * Opens a session. Without a run id (P2 spike) the caller supplies the base URL and the pool's own slot
 * limit applies. With a run id the app URL and fixture come from the active run, the run must still accept
 * work, and the slot comes from the run's scheduler (queued, bounded, cancellable).
 */
export function createSessionOpenHandler({
  sessions,
  runs,
}: {
  sessions: SessionManager;
  runs: SessionRunAccess;
}): CommandHandler<"session open"> {
  return async (request) => {
    let appUrl = request.baseUrl;
    let fixture: FixtureDeclaration = { declared: false };
    let lease: SlotLease | null = null;
    let targetMode: TargetMode = "local";
    let allowWrites = false;
    let extraOrigins: string[] = [];
    let allowLocalWrites = false;
    if (request.runId !== undefined) {
      const prepared = await runs.prepareSession({ runId: request.runId, profile: request.profile, executionKey: request.executionKey });
      if (!prepared.ok) {
        return prepared;
      }
      lease = prepared.result.lease;
      fixture = prepared.result.fixture;
      targetMode = prepared.result.targetMode;
      allowWrites = prepared.result.allowWrites;
      extraOrigins = prepared.result.extraOrigins;
      allowLocalWrites = prepared.result.allowLocalWrites;
      appUrl = appUrl ?? prepared.result.appUrl;
    }
    if (appUrl === undefined) {
      return failure("run-not-available", "a session without a run needs --baseUrl");
    }
    const baseUrl = new URL(appUrl);
    if (!allowsTargetHost({ hostname: baseUrl.hostname, targetMode })) {
      lease?.release();
      return failure("host-not-local", `${baseUrl.hostname} is not a loopback or private host`);
    }
    const assessment = assessProfile({ profile: request.profile, fixture, targetMode });
    if (assessment.status === "rejected") {
      lease?.release();
      return failure(assessment.code, assessment.reason);
    }
    try {
      const session = await sessions.open({
        runId: request.runId ?? null,
        attemptId: request.attemptId,
        executionKey: request.executionKey,
        targetInstance: request.targetInstance,
        baseUrl: baseUrl.toString(),
        profile: request.profile,
        fixture,
        targetMode,
        allowWrites,
        extraOrigins,
        allowLocalWrites,
      });
      if (lease !== null) {
        runs.sessionOpened({ sessionId: session.sessionId, lease });
      }
      return { ok: true, result: { sessionId: session.sessionId, label: session.label, conditions: session.conditions } };
    } catch (error) {
      if (lease !== null) {
        runs.sessionFailed({ lease });
      }
      return mapOpenError(error);
    }
  };
}

export function createSessionCloseHandler({
  sessions,
  runs,
}: {
  sessions: SessionManager;
  runs: SessionRunAccess;
}): CommandHandler<"session close"> {
  return async (request) => {
    const session = sessions.get(request.sessionId);
    if (session === undefined) {
      return { ok: true, result: { closed: false } };
    }
    // `runId` is optional on close (contract amendment). When given it must match the session's run.
    if (request.runId !== undefined && session.runId !== null && session.runId !== request.runId) {
      return failure("session-run-mismatch", `session ${request.sessionId} belongs to run ${session.runId}`);
    }
    await sessions.close(request.sessionId);
    runs.sessionClosed({ sessionId: request.sessionId });
    return { ok: true, result: { closed: true } };
  };
}
