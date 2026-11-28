import type {
  ConditionEvent,
  ConditionKind,
  ConditionMeasurement,
  ConditionTrigger,
  RelativeRequestMatch,
} from "@sentra/contracts";

/** Identity every condition event of one execution carries. */
export interface ConditionEventIdentity {
  executionKey: string;
  attemptId: string;
  profileHash: string;
}

export interface ScheduleConditionInput {
  condition: ConditionKind;
  trigger: ConditionTrigger;
  measurements: ConditionMeasurement[];
  origin: ConditionEvent["origin"];
}

export interface FireConditionInput {
  requestMatch?: RelativeRequestMatch;
  measurements?: ConditionMeasurement[];
}

export interface RestoreConditionInput {
  measurements?: ConditionMeasurement[];
  cleanup?: "restored" | "failed";
}

/**
 * Collects the scheduled/fired/restored lifecycle of every condition of one execution.
 * P4 persists `list()`; nothing here writes files.
 */
export class ConditionEventRecorder {
  private readonly events = new Map<string, ConditionEvent>();
  private sequence = 0;

  constructor(
    private readonly identity: ConditionEventIdentity,
    private readonly now: () => Date = () => new Date(),
  ) {}

  schedule(input: ScheduleConditionInput): string {
    this.sequence += 1;
    const id = `${this.identity.attemptId}-${input.condition}-${this.sequence}`;
    this.events.set(id, {
      id,
      executionKey: this.identity.executionKey,
      attemptId: this.identity.attemptId,
      profileHash: this.identity.profileHash,
      condition: input.condition,
      scheduledAt: this.now().toISOString(),
      firedAt: null,
      restoredAt: null,
      trigger: input.trigger,
      requestMatch: null,
      measurements: input.measurements,
      origin: input.origin,
      cleanup: "pending",
    });
    return id;
  }

  markFired(id: string, input: FireConditionInput = {}): void {
    const event = this.require(id);
    this.events.set(id, {
      ...event,
      firedAt: event.firedAt ?? this.now().toISOString(),
      requestMatch: input.requestMatch ?? event.requestMatch,
      measurements: input.measurements ?? event.measurements,
    });
  }

  markRestored(id: string, input: RestoreConditionInput = {}): void {
    const event = this.require(id);
    const cleanup = input.cleanup ?? "restored";
    this.events.set(id, {
      ...event,
      firedAt: event.firedAt ?? this.now().toISOString(),
      restoredAt: this.now().toISOString(),
      measurements: input.measurements ?? event.measurements,
      cleanup,
    });
  }

  /** A scheduled condition that never fired has nothing to restore. */
  markNotRequired(id: string): void {
    const event = this.require(id);
    this.events.set(id, { ...event, cleanup: "not-required" });
  }

  /** Records an event whose whole lifecycle happened at once, e.g. an unshaped page. */
  recordInstant(input: ScheduleConditionInput & { cleanup: ConditionEvent["cleanup"] }): string {
    const id = this.schedule(input);
    const event = this.require(id);
    this.events.set(id, { ...event, firedAt: event.scheduledAt, cleanup: input.cleanup });
    return id;
  }

  isFired(id: string): boolean {
    return this.require(id).firedAt !== null;
  }

  list(): ConditionEvent[] {
    return [...this.events.values()];
  }

  private require(id: string): ConditionEvent {
    const event = this.events.get(id);
    if (event === undefined) {
      throw new Error(`unknown condition event ${id}`);
    }
    return event;
  }
}
