/**
 * Global browser-slot admission. Every context (execution, crawl, repro, verification, calibration) takes a
 * slot from here, so all callers share one cap. Admission is FIFO with a bounded queue.
 */

/**
 * - `baseline`: desktop-baseline plan executions. Run first, in parallel up to the effective slots.
 * - `adverse`: other plan executions. Wait behind the baseline barrier.
 * - `general`: map, repro, verify and anything else that needs a context.
 */
export type SlotWorkClass = "baseline" | "adverse" | "general";

export type SchedulerErrorCode = "queue-full" | "cancelled" | "closed" | "wait-timeout";

export class SchedulerError extends Error {
  constructor(
    readonly code: SchedulerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SchedulerError";
  }
}

export interface SlotLease {
  readonly id: number;
  readonly workClass: SlotWorkClass;
  /** Frees the slot and admits waiting work. Idempotent. */
  release(): void;
}

export interface AcquireSlotParams {
  workClass: SlotWorkClass;
  signal?: AbortSignal;
  /** Rejects with `wait-timeout` when no slot is granted in time. */
  waitTimeoutMs?: number;
  /** Labels the recorded queue wait; callers that do not know them leave them out (recorded as null). */
  executionKey?: string;
  attemptId?: string;
}

/** Queue time of one granted admission. Cancelled or timed-out waits are not reported. */
export interface SlotWaitEvent {
  executionKey: string | null;
  attemptId: string | null;
  queuedAt: string;
  admittedAt: string;
}

export interface SchedulerStats {
  effectiveSlots: number;
  /** Cap actually in force: the effective slots (the baseline barrier orders work, it no longer lowers the cap). */
  admissionCap: number;
  active: number;
  queued: number;
  peakActive: number;
  peakQueued: number;
  baselineBarrierHeld: boolean;
  closed: boolean;
}

export interface AdmissionEvent {
  at: string;
  kind: "reduced" | "barrier-armed" | "barrier-released" | "cancelled" | "limit-set";
  from: number | null;
  to: number | null;
  reason: string;
}

export interface SchedulerParams {
  effectiveSlots?: number;
  maxQueue?: number;
  now?: () => Date;
  onEvent?: (event: AdmissionEvent) => void;
  onWait?: (event: SlotWaitEvent) => void;
}

interface Waiter {
  workClass: SlotWorkClass;
  grant: (lease: SlotLease) => void;
  fail: (error: SchedulerError) => void;
  cleanup: () => void;
}

export const DEFAULT_MAX_QUEUE = 1000;

export class SlotScheduler {
  private effectiveSlots: number;
  private readonly maxQueue: number;
  private readonly now: () => Date;
  private readonly onEvent: (event: AdmissionEvent) => void;
  private readonly onWait: (event: SlotWaitEvent) => void;
  private readonly waiters: Waiter[] = [];
  private readonly active = new Map<number, SlotWorkClass>();
  private nextLeaseId = 1;
  private barrierHeld = false;
  private closed = false;
  private exclusive = false;
  private peakActive = 0;
  private peakQueued = 0;
  private exclusiveWaiters: Array<() => void> = [];

  constructor({ effectiveSlots = 1, maxQueue = DEFAULT_MAX_QUEUE, now = () => new Date(), onEvent = () => undefined, onWait = () => undefined }: SchedulerParams = {}) {
    this.effectiveSlots = clampSlots(effectiveSlots);
    this.maxQueue = Math.max(1, maxQueue);
    this.now = now;
    this.onEvent = onEvent;
    this.onWait = onWait;
  }

  stats(): SchedulerStats {
    return {
      effectiveSlots: this.effectiveSlots,
      admissionCap: this.admissionCap(),
      active: this.active.size,
      queued: this.waiters.length,
      peakActive: this.peakActive,
      peakQueued: this.peakQueued,
      baselineBarrierHeld: this.barrierHeld,
      closed: this.closed,
    };
  }

  /** Sets the effective limit. Raising admits queued work; lowering never evicts a lease already granted. */
  setEffectiveSlots({ slots, reason }: { slots: number; reason: string }): void {
    const next = clampSlots(slots);
    if (next !== this.effectiveSlots) {
      this.emit({ kind: "limit-set", from: this.effectiveSlots, to: next, reason });
    }
    this.effectiveSlots = next;
    this.pump();
  }

  /**
   * Resource pressure: drop to the highest validated tier below the current limit (or one slot). Queued
   * work is kept. Never raises.
   */
  reduceForPressure({ validatedTiers, reason }: { validatedTiers: number[]; reason: string }): number {
    const lower = validatedTiers.filter((tier) => tier < this.effectiveSlots);
    const target = lower.length > 0 ? Math.max(...lower) : 1;
    if (target < this.effectiveSlots) {
      this.emit({ kind: "reduced", from: this.effectiveSlots, to: target, reason });
      this.effectiveSlots = target;
    }
    return this.effectiveSlots;
  }

  /** Marks the baseline phase (reported in stats); scenario run orders each adverse execution after its own baseline. */
  armBaselineBarrier(): void {
    if (!this.barrierHeld) {
      this.barrierHeld = true;
      this.emit({ kind: "barrier-armed", from: null, to: this.effectiveSlots, reason: `baseline executes first at ${this.effectiveSlots} slot(s)` });
    }
  }

  completeBaseline(): void {
    if (this.barrierHeld) {
      this.barrierHeld = false;
      this.emit({ kind: "barrier-released", from: this.effectiveSlots, to: this.effectiveSlots, reason: "baseline executions completed" });
      this.pump();
    }
  }

  acquire({ workClass, signal, waitTimeoutMs, executionKey, attemptId }: AcquireSlotParams): Promise<SlotLease> {
    if (this.closed) {
      return Promise.reject(new SchedulerError("closed", "the scheduler is closed; the run is stopping"));
    }
    if (signal?.aborted === true) {
      return Promise.reject(new SchedulerError("cancelled", "cancelled before a slot was requested"));
    }
    const queuedAt = this.now().toISOString();
    const reportWait = (): void => {
      this.onWait({ executionKey: executionKey ?? null, attemptId: attemptId ?? null, queuedAt, admittedAt: this.now().toISOString() });
    };
    if (this.waiters.length === 0 && this.canAdmit({ workClass })) {
      const lease = this.grant({ workClass });
      reportWait();
      return Promise.resolve(lease);
    }
    if (this.waiters.length >= this.maxQueue) {
      return Promise.reject(new SchedulerError("queue-full", `browser-slot queue is full (${this.maxQueue} waiting)`));
    }
    return new Promise<SlotLease>((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      const onAbort = (): void => {
        this.removeWaiter(waiter);
        reject(new SchedulerError("cancelled", "cancelled while waiting for a browser slot"));
      };
      const waiter: Waiter = {
        workClass,
        grant: (lease) => {
          reportWait();
          resolve(lease);
        },
        fail: (error) => reject(error),
        cleanup: () => {
          if (timer !== null) {
            clearTimeout(timer);
          }
          signal?.removeEventListener("abort", onAbort);
        },
      };
      if (waitTimeoutMs !== undefined) {
        timer = setTimeout(() => {
          this.removeWaiter(waiter);
          reject(new SchedulerError("wait-timeout", `no browser slot within ${waitTimeoutMs} ms`));
        }, waitTimeoutMs);
        timer.unref();
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiters.push(waiter);
      this.peakQueued = Math.max(this.peakQueued, this.waiters.length);
      this.pump();
    });
  }

  /**
   * Runs `task` with nothing else holding a slot and nothing new admitted (capacity calibration needs the
   * machine to itself). Waits for active leases to drain.
   */
  async runExclusive<Result>(task: () => Promise<Result>): Promise<Result> {
    if (this.exclusive) {
      throw new SchedulerError("closed", "another exclusive task is running");
    }
    this.exclusive = true;
    try {
      while (this.active.size > 0) {
        await new Promise<void>((done) => this.exclusiveWaiters.push(done));
      }
      return await task();
    } finally {
      this.exclusive = false;
      this.pump();
    }
  }

  /** Cancels queued work and refuses new requests. Granted leases stay until released. */
  close({ reason }: { reason: string }): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.emit({ kind: "cancelled", from: this.waiters.length, to: 0, reason });
    for (const waiter of this.waiters.splice(0)) {
      waiter.cleanup();
      waiter.fail(new SchedulerError("closed", reason));
    }
  }

  private admissionCap(): number {
    return this.effectiveSlots;
  }

  private canAdmit({ workClass }: { workClass: SlotWorkClass }): boolean {
    if (this.exclusive || this.active.size >= this.admissionCap()) {
      return false;
    }
    return true;
  }

  private grant({ workClass }: { workClass: SlotWorkClass }): SlotLease {
    const id = this.nextLeaseId;
    this.nextLeaseId += 1;
    this.active.set(id, workClass);
    this.peakActive = Math.max(this.peakActive, this.active.size);
    let released = false;
    return {
      id,
      workClass,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        this.active.delete(id);
        if (this.active.size === 0) {
          for (const done of this.exclusiveWaiters.splice(0)) {
            done();
          }
        }
        this.pump();
      },
    };
  }

  /** Admits adverse waiters first (slow profiles, longest jobs), then the rest in arrival order. */
  private pump(): void {
    for (const waiter of this.waiters.filter((candidate) => candidate.workClass === "adverse")) {
      if (this.exclusive || this.active.size >= this.admissionCap()) {
        return;
      }
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.cleanup();
      waiter.grant(this.grant({ workClass: waiter.workClass }));
    }
    for (let index = 0; index < this.waiters.length; ) {
      const waiter = this.waiters[index];
      if (waiter === undefined) {
        break;
      }
      if (this.exclusive || this.active.size >= this.admissionCap()) {
        break;
      }
      if (!this.canAdmit({ workClass: waiter.workClass })) {
        index += 1;
        continue;
      }
      this.waiters.splice(index, 1);
      waiter.cleanup();
      waiter.grant(this.grant({ workClass: waiter.workClass }));
    }
  }

  private removeWaiter(waiter: Waiter): void {
    const index = this.waiters.indexOf(waiter);
    if (index !== -1) {
      this.waiters.splice(index, 1);
    }
    waiter.cleanup();
  }

  private emit({ kind, from, to, reason }: Omit<AdmissionEvent, "at">): void {
    this.onEvent({ at: this.now().toISOString(), kind, from, to, reason });
  }
}

function clampSlots(slots: number): number {
  return Math.max(1, Math.min(50, Math.floor(slots)));
}
