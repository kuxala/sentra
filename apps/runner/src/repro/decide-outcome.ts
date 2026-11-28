import { ReproObservationSchema } from "@sentra/contracts";
import type { CompletionMarker, RelativeRequestMatch, ReproOutcome } from "@sentra/contracts";
import { CHILD_EXIT } from "./context";

/**
 * Maps what the harness observed to one `ReproResult` outcome. Pure and total: the only way to `bug-present` is a
 * valid defect-specific observation whose exit code, signature, measured evidence and condition evidence all agree.
 * Everything unexpected (exceptions, missing completion, bad exit codes, signals, timeouts) is script-error or blocked.
 */

export type ChildEnd =
  | { kind: "exited"; exitCode: number | null; signal: string | null }
  | { kind: "spawn-error"; message: string }
  | { kind: "timeout"; timeoutMs: number }
  | { kind: "cancelled"; reason: string };

export type ChildReport =
  | { kind: "none" }
  | { kind: "module-error"; message: string }
  | { kind: "complete"; observation: unknown };

/** What the session and step log say about the attempt, independent of what the module claims. */
export interface EnvironmentEvidence {
  infrastructureError: string | null;
  policyDenials: string[];
  navigationRefused: string | null;
  /** First browser action that failed (timeout, missing element...). A failed action is never evidence of a defect. */
  failedAction: string | null;
  unshapedPageEventIds: string[];
  /** Expected-injection conditions of the profile that never fired. */
  unfiredInjections: string[];
  /** Profile API-rule selectors without a matching fired event. */
  uncoveredSelectors: RelativeRequestMatch[];
}

export interface DecideParams {
  end: ChildEnd;
  report: ChildReport;
  stepsExecuted: number;
  expectedSignature: string;
  evidence: EnvironmentEvidence;
}

export interface Decision {
  outcome: ReproOutcome;
  exitCode: number | null;
  marker: CompletionMarker;
  setupState: "ready" | "unsupported" | "failed";
  executionErrorReason: string | null;
  defectSignature: string | null;
  expectedObservation: string | null;
}

function exitCodeOf({ end }: { end: ChildEnd }): number | null {
  return end.kind === "exited" ? end.exitCode : null;
}

function nonValid({
  outcome,
  end,
  reason,
  marker,
  setupState = "failed",
  observation,
}: {
  outcome: Extract<ReproOutcome, "script-error" | "blocked">;
  end: ChildEnd;
  reason: string;
  marker: CompletionMarker;
  setupState?: "unsupported" | "failed";
  observation?: { defectSignature: string; expectedObservation: string };
}): Decision {
  return {
    outcome,
    exitCode: exitCodeOf({ end }),
    marker,
    setupState,
    executionErrorReason: reason,
    defectSignature: observation?.defectSignature ?? null,
    expectedObservation: observation?.expectedObservation ?? null,
  };
}

function describeSelector(selector: RelativeRequestMatch): string {
  return `${selector.method} ${selector.relativePath} #${selector.occurrence}`;
}

function endProblem({ end }: { end: ChildEnd }): { outcome: "script-error" | "blocked"; reason: string } | null {
  switch (end.kind) {
    case "cancelled":
      return { outcome: "blocked", reason: `attempt cancelled: ${end.reason}` };
    case "spawn-error":
      return { outcome: "script-error", reason: `repro process did not start: ${end.message}` };
    case "timeout":
      return { outcome: "script-error", reason: `attempt exceeded its ${end.timeoutMs} ms limit and was killed` };
    case "exited":
      return end.signal === null ? null : { outcome: "script-error", reason: `repro process ended by signal ${end.signal}` };
  }
}

export function decideOutcome({ end, report, stepsExecuted, expectedSignature, evidence }: DecideParams): Decision {
  const missing = (reason: string): CompletionMarker => ({ status: "missing", reason });

  if (evidence.infrastructureError !== null) {
    return nonValid({ outcome: "blocked", end, reason: `infrastructure error: ${evidence.infrastructureError}`, marker: missing("attempt did not complete") });
  }
  const problem = endProblem({ end });
  if (problem !== null) {
    return nonValid({ outcome: problem.outcome, end, reason: problem.reason, marker: missing(problem.reason) });
  }
  // Policy denials, refused navigation and unshaped pages mean the browser policy or profile did not hold: never evidence.
  if (evidence.policyDenials.length > 0) {
    const reason = `origin policy denied ${evidence.policyDenials.length} request(s): ${evidence.policyDenials.slice(0, 3).join("; ")}`;
    return nonValid({ outcome: "blocked", end, reason, marker: missing(reason) });
  }
  if (evidence.navigationRefused !== null) {
    const reason = `navigation refused: ${evidence.navigationRefused}`;
    return nonValid({ outcome: "blocked", end, reason, marker: missing(reason) });
  }
  if (evidence.unshapedPageEventIds.length > 0) {
    const reason = "an extra page opened during a shaped or CPU-slowed profile, so the profile no longer applied to it";
    return nonValid({ outcome: "blocked", end, reason, marker: missing(reason) });
  }
  if (report.kind === "module-error") {
    return nonValid({ outcome: "script-error", end, reason: report.message, marker: missing(report.message) });
  }
  if (report.kind === "none") {
    const reason = `process ended (exit ${exitCodeOf({ end }) ?? "none"}) without a completion marker`;
    return nonValid({ outcome: "script-error", end, reason, marker: missing(reason) });
  }
  const parsed = ReproObservationSchema.safeParse(report.observation);
  if (!parsed.success) {
    const reason = `completion marker is not a valid observation: ${parsed.error.issues[0]?.message ?? "unknown"}`;
    return nonValid({ outcome: "script-error", end, reason, marker: { status: "invalid", reason } });
  }
  const observation = parsed.data;
  const marker: CompletionMarker = { status: "valid", observation };
  const identity = { defectSignature: observation.defectSignature, expectedObservation: observation.expectedObservation };

  if (observation.result === "unsupported") {
    return nonValid({ outcome: "blocked", end, reason: `unsupported setup: ${observation.reason ?? "no reason given"}`, marker, setupState: "unsupported", observation: identity });
  }
  if (observation.result === "error") {
    return nonValid({ outcome: "script-error", end, reason: `module reported an error: ${observation.reason ?? "no reason given"}`, marker, observation: identity });
  }
  if (evidence.failedAction !== null) {
    return nonValid({ outcome: "script-error", end, reason: `a browser action failed: ${evidence.failedAction}`, marker, observation: identity });
  }
  const wantExit = observation.result === "defect-present" ? CHILD_EXIT.defectPresent : CHILD_EXIT.expectedBehavior;
  if (exitCodeOf({ end }) !== wantExit) {
    return nonValid({ outcome: "script-error", end, reason: `exit code ${exitCodeOf({ end }) ?? "none"} does not match ${observation.result} (expected ${wantExit})`, marker, observation: identity });
  }
  if (observation.defectSignature !== expectedSignature) {
    return nonValid({ outcome: "script-error", end, reason: `observation defect signature does not equal the bug note's ("${expectedSignature}")`, marker, observation: identity });
  }
  if (stepsExecuted === 0) {
    return nonValid({ outcome: "script-error", end, reason: "no instrumented browser step ran, so the observation has no evidence", marker, observation: identity });
  }
  if (Object.keys(observation.measuredActual).length === 0) {
    return nonValid({ outcome: "script-error", end, reason: "observation has no measured values", marker, observation: identity });
  }
  if (evidence.unfiredInjections.length > 0) {
    return nonValid({ outcome: "blocked", end, reason: `injected condition did not fire: ${evidence.unfiredInjections.join(", ")}`, marker, observation: identity });
  }
  if (evidence.uncoveredSelectors.length > 0) {
    return nonValid({ outcome: "blocked", end, reason: `fault selector never fired: ${evidence.uncoveredSelectors.map(describeSelector).join(", ")}`, marker, observation: identity });
  }
  return {
    outcome: observation.result === "defect-present" ? "bug-present" : "bug-absent",
    exitCode: wantExit,
    marker,
    setupState: "ready",
    executionErrorReason: null,
    defectSignature: observation.defectSignature,
    expectedObservation: observation.expectedObservation,
  };
}
