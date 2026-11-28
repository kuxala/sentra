import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SchedulerError, SlotScheduler } from "./scheduler";
import type { SlotLease } from "./scheduler";

function settled(promise: Promise<SlotLease>): { state: "pending" | "granted" | "rejected"; lease: SlotLease | null; error: unknown } {
  const result: { state: "pending" | "granted" | "rejected"; lease: SlotLease | null; error: unknown } = { state: "pending", lease: null, error: null };
  promise.then(
    (lease) => {
      result.state = "granted";
      result.lease = lease;
    },
    (error: unknown) => {
      result.state = "rejected";
      result.error = error;
    },
  );
  return result;
}

const tick = (): Promise<void> => new Promise((done) => setImmediate(done));

describe("shared cap", () => {
  it("all callers share one cap and a release admits the next waiter in order", async () => {
    const scheduler = new SlotScheduler({ effectiveSlots: 2 });
    const first = await scheduler.acquire({ workClass: "general" });
    await scheduler.acquire({ workClass: "general" });
    const third = settled(scheduler.acquire({ workClass: "general" }));
    const fourth = settled(scheduler.acquire({ workClass: "adverse" }));
    await tick();
    assert.equal(third.state, "pending");
    assert.equal(scheduler.stats().active, 2);
    first.release();
    await tick();
    assert.equal(third.state, "granted");
    assert.equal(fourth.state, "pending");
    assert.equal(scheduler.stats().peakActive, 2);
  });

  it("release is idempotent", async () => {
    const scheduler = new SlotScheduler({ effectiveSlots: 1 });
    const lease = await scheduler.acquire({ workClass: "general" });
    lease.release();
    lease.release();
    assert.equal(scheduler.stats().active, 0);
  });

  it("never exceeds 50 and never goes below 1", () => {
    assert.equal(new SlotScheduler({ effectiveSlots: 500 }).stats().effectiveSlots, 50);
    assert.equal(new SlotScheduler({ effectiveSlots: 0 }).stats().effectiveSlots, 1);
  });
});

describe("baseline barrier", () => {
  it("runs baseline alone at one slot and holds adverse work until baseline completes", async () => {
    const scheduler = new SlotScheduler({ effectiveSlots: 4 });
    scheduler.armBaselineBarrier();
    const baselineA = await scheduler.acquire({ workClass: "baseline" });
    const baselineB = settled(scheduler.acquire({ workClass: "baseline" }));
    const adverse = settled(scheduler.acquire({ workClass: "adverse" }));
    await tick();
    assert.equal(scheduler.stats().admissionCap, 1);
    assert.equal(baselineB.state, "pending");
    assert.equal(adverse.state, "pending");
    baselineA.release();
    await tick();
    assert.equal(baselineB.state, "granted");
    assert.equal(adverse.state, "pending");
    baselineB.lease?.release();
    scheduler.completeBaseline();
    await tick();
    assert.equal(adverse.state, "granted");
    assert.equal(scheduler.stats().admissionCap, 4);
  });

  it("a baseline request is not stuck behind a waiting adverse request", async () => {
    const scheduler = new SlotScheduler({ effectiveSlots: 4 });
    scheduler.armBaselineBarrier();
    const adverse = settled(scheduler.acquire({ workClass: "adverse" }));
    const baseline = settled(scheduler.acquire({ workClass: "baseline" }));
    await tick();
    assert.equal(adverse.state, "pending");
    assert.equal(baseline.state, "granted");
  });
});

describe("bounded queue and cancellation", () => {
  it("rejects with queue-full instead of growing without bound", async () => {
    const scheduler = new SlotScheduler({ effectiveSlots: 1, maxQueue: 1 });
    await scheduler.acquire({ workClass: "general" });
    settled(scheduler.acquire({ workClass: "general" }));
    await assert.rejects(scheduler.acquire({ workClass: "general" }), (error: unknown) => error instanceof SchedulerError && error.code === "queue-full");
  });

  it("an aborted waiter leaves the queue and does not take a slot later", async () => {
    const scheduler = new SlotScheduler({ effectiveSlots: 1 });
    const held = await scheduler.acquire({ workClass: "general" });
    const controller = new AbortController();
    const waiting = settled(scheduler.acquire({ workClass: "general", signal: controller.signal }));
    controller.abort();
    await tick();
    assert.equal(waiting.state, "rejected");
    held.release();
    assert.equal(scheduler.stats().queued, 0);
    assert.equal(scheduler.stats().active, 0);
  });

  it("close cancels queued work, refuses new requests and leaves granted leases alone", async () => {
    const scheduler = new SlotScheduler({ effectiveSlots: 1 });
    const held = await scheduler.acquire({ workClass: "general" });
    const waiting = settled(scheduler.acquire({ workClass: "general" }));
    scheduler.close({ reason: "run stopped" });
    await tick();
    assert.equal(waiting.state, "rejected");
    assert.equal(scheduler.stats().active, 1);
    await assert.rejects(scheduler.acquire({ workClass: "general" }), (error: unknown) => error instanceof SchedulerError && error.code === "closed");
    held.release();
  });

  it("times out a waiter that gets no slot in time", async () => {
    const scheduler = new SlotScheduler({ effectiveSlots: 1 });
    await scheduler.acquire({ workClass: "general" });
    await assert.rejects(
      scheduler.acquire({ workClass: "general", waitTimeoutMs: 20 }),
      (error: unknown) => error instanceof SchedulerError && error.code === "wait-timeout",
    );
  });
});

describe("pressure reduction", () => {
  it("drops to the highest validated tier below the current limit, keeps queued work, never raises", async () => {
    const events: string[] = [];
    const scheduler = new SlotScheduler({ effectiveSlots: 10, onEvent: (event) => events.push(event.kind) });
    const leases = await Promise.all(Array.from({ length: 10 }, () => scheduler.acquire({ workClass: "general" })));
    const queued = settled(scheduler.acquire({ workClass: "general" }));
    assert.equal(scheduler.reduceForPressure({ validatedTiers: [1, 2, 5, 10], reason: "memory" }), 5);
    for (const lease of leases.slice(0, 5)) {
      lease.release();
    }
    await tick();
    assert.equal(queued.state, "pending");
    leases[5]?.release();
    await tick();
    assert.equal(queued.state, "granted");
    assert.equal(scheduler.reduceForPressure({ validatedTiers: [1, 2, 5, 10], reason: "memory" }), 2);
    assert.equal(scheduler.reduceForPressure({ validatedTiers: [], reason: "memory" }), 1);
    assert.equal(scheduler.reduceForPressure({ validatedTiers: [1, 2, 5, 10], reason: "recovered" }), 1);
    assert.ok(events.includes("reduced"));
  });
});

describe("runExclusive", () => {
  it("waits for active leases and blocks new admissions while it runs", async () => {
    const scheduler = new SlotScheduler({ effectiveSlots: 4 });
    const lease = await scheduler.acquire({ workClass: "general" });
    const order: string[] = [];
    const exclusive = scheduler.runExclusive(async () => {
      order.push("exclusive");
      await tick();
      order.push("exclusive-done");
    });
    await tick();
    assert.deepEqual(order, []);
    lease.release();
    await tick();
    const during = settled(scheduler.acquire({ workClass: "general" }));
    await exclusive;
    await tick();
    assert.deepEqual(order, ["exclusive", "exclusive-done"]);
    assert.equal(during.state, "granted");
  });
});
