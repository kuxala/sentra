import { RunLimitsSchema } from "@sentra/contracts";
import type { RunLimits } from "@sentra/contracts";

/** The locked maxima. Fixture-only configuration may lower them, never expand them. */
export const LOCKED_RUN_LIMITS: RunLimits = {
  executionBudgetMs: 30 * 60 * 1000,
  cleanupGraceMs: 2 * 60 * 1000,
  actionTimeoutMs: 10 * 1000,
  startupTimeoutMs: 60 * 1000,
  reproTimeoutMs: 60 * 1000,
  fixAgentTimeoutMs: 5 * 60 * 1000,
  maxModelTestingRoles: 3,
  maxFixAuthors: 2,
};

/** Merges requested overrides onto the locked defaults. The contract caps every field at its default. */
export function resolveRunLimits({ overrides }: { overrides: Partial<RunLimits> | undefined }): RunLimits {
  const merged: Record<string, unknown> = { ...LOCKED_RUN_LIMITS };
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return RunLimitsSchema.parse(merged);
}

export type StopKind = "stop" | "deadline";

export type RunWindow = "executing" | "cleanup-grace" | "closed";

export type WorkAdmission =
  | { admitted: true }
  | { admitted: false; kind: StopKind; reason: string };

export interface StopRequest {
  kind: StopKind;
  reason: string;
}

export interface RunLimitsControllerParams {
  limits: RunLimits;
  /** Preflight start, epoch ms. The execution budget runs from here. */
  startedAtMs: number;
  now: () => number;
}

/**
 * Time and cancellation for one run. Before the stop or deadline new work is admitted; afterwards new
 * testing, fixing and verification work is refused, while cleanup, terminal-state writes, tables, metrics
 * and the partial report stay allowed until the cleanup grace ends.
 */
export class RunLimitsController {
  private stopRequest: (StopRequest & { atMs: number }) | null = null;
  private readonly abort = new AbortController();

  constructor(private readonly params: RunLimitsControllerParams) {}

  /** Aborted when the run stops or expires. Pass it to anything cancellable. */
  get signal(): AbortSignal {
    return this.abort.signal;
  }

  get limits(): RunLimits {
    return this.params.limits;
  }

  executionDeadlineMs(): number {
    return this.params.startedAtMs + this.params.limits.executionBudgetMs;
  }

  /** The stop request in force, expiring the run first when its deadline has passed. */
  currentStop(): StopRequest | null {
    this.expireIfDue();
    return this.stopRequest === null ? null : { kind: this.stopRequest.kind, reason: this.stopRequest.reason };
  }

  /** First stop wins; a later stop or deadline never changes the recorded cause. */
  requestStop({ kind, reason }: StopRequest): StopRequest {
    if (this.stopRequest === null) {
      this.stopRequest = { kind, reason, atMs: kind === "deadline" ? Math.min(this.params.now(), this.executionDeadlineMs()) : this.params.now() };
      this.abort.abort(new Error(reason));
    }
    return { kind: this.stopRequest.kind, reason: this.stopRequest.reason };
  }

  expireIfDue(): void {
    if (this.stopRequest === null && this.params.now() >= this.executionDeadlineMs()) {
      this.requestStop({
        kind: "deadline",
        reason: `execution budget of ${Math.round(this.params.limits.executionBudgetMs / 1000)} s exhausted`,
      });
    }
  }

  admitWork(): WorkAdmission {
    const stop = this.currentStop();
    return stop === null ? { admitted: true } : { admitted: false, kind: stop.kind, reason: stop.reason };
  }

  /** End of the cleanup/partial-report grace; null while the run is still executing. */
  cleanupDeadlineMs(): number | null {
    this.expireIfDue();
    return this.stopRequest === null ? null : this.stopRequest.atMs + this.params.limits.cleanupGraceMs;
  }

  window(): RunWindow {
    const cleanupDeadline = this.cleanupDeadlineMs();
    if (cleanupDeadline === null) {
      return "executing";
    }
    return this.params.now() < cleanupDeadline ? "cleanup-grace" : "closed";
  }

  /** Tables, metrics and the partial report run until the grace ends. Resource cleanup itself is never refused. */
  admitReportingWork(): boolean {
    return this.window() !== "closed";
  }

  msUntilExecutionDeadline(): number {
    return Math.max(0, this.executionDeadlineMs() - this.params.now());
  }
}
