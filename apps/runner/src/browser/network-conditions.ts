import type { BrowserContext, CDPSession } from "playwright";
import type { BrowserProfile, ConditionTrigger } from "@sentra/contracts";
import type { ConditionEventRecorder } from "./condition-events";
import type { TriggerHub } from "./triggers";

export interface ApplyNetworkConditionsParams {
  context: BrowserContext;
  /** One CDP session on the execution's only page; shaping is per page target (P0). */
  cdp: CDPSession;
  profile: BrowserProfile;
  recorder: ConditionEventRecorder;
  triggers: TriggerHub;
  now?: () => number;
}

/** What was applied and how it is restored. `transportApplied` is null when the transport is normal. */
export interface NetworkConditionHandle {
  transportApplied: string | null;
  cacheApplied: string;
  /** Runs `task` with transport shaping lifted, then re-applies it. A no-op wrapper when the profile is not throttled. */
  withoutShaping<T>(task: () => Promise<T>): Promise<T>;
  /** Always restores; safe to call twice, after failure, cancellation and before context close. */
  reset(): Promise<void>;
}

const BYTES_PER_KILOBIT = 1000 / 8;

function kbitToBytesPerSecond(kbit: number): number {
  return Math.round(kbit * BYTES_PER_KILOBIT);
}

/**
 * Transport shaping and scheduled offline, proven in P0. Shaping is CDP `Network.emulateNetworkConditions`
 * on the page target (bandwidth, latency), with the HTTP cache disabled when the profile says so, because a
 * cache hit would bypass shaping. Offline uses `context.setOffline` and is triggered at an action boundary.
 */
export async function applyNetworkConditions(params: ApplyNetworkConditionsParams): Promise<NetworkConditionHandle> {
  const { context, cdp, profile, recorder, triggers } = params;
  const now = params.now ?? Date.now;
  const { network, cachePolicy } = profile;
  const restorers: Array<() => Promise<void>> = [];
  let resetDone = false;

  await cdp.send("Network.enable");
  if (cachePolicy.httpCache === "disabled") {
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    restorers.push(() => cdp.send("Network.setCacheDisabled", { cacheDisabled: false }).then(() => undefined));
  }

  let transportApplied: string | null = null;
  let shape: (() => Promise<void>) | null = null;
  let unshape: (() => Promise<void>) | null = null;
  if (network.mode === "throttled") {
    const eventId = recorder.schedule({
      condition: "network-throttle",
      trigger: { kind: "after-step", stepIndex: 0 },
      measurements: [
        { metric: "latency-ms", target: network.addedLatencyMs, observed: null },
        { metric: "download-kbit-per-second", target: network.downloadKbitPerSecond, observed: null },
        { metric: "upload-kbit-per-second", target: network.uploadKbitPerSecond, observed: null },
      ],
      origin: "expected-injection",
    });
    shape = () =>
      cdp
        .send("Network.emulateNetworkConditions", {
          offline: false,
          latency: network.addedLatencyMs,
          downloadThroughput: kbitToBytesPerSecond(network.downloadKbitPerSecond),
          uploadThroughput: kbitToBytesPerSecond(network.uploadKbitPerSecond),
        })
        .then(() => undefined);
    unshape = () =>
      cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).then(() => undefined);
    await shape();
    recorder.markFired(eventId);
    transportApplied = `${network.addedLatencyMs} ms latency, ${network.downloadKbitPerSecond} kbit/s down, ${network.uploadKbitPerSecond} kbit/s up (CDP, page-scoped)`;
    restorers.push(async () => {
      await cdp
        .send("Network.emulateNetworkConditions", {
          offline: false,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        })
        .then(() => recorder.markRestored(eventId), () => recorder.markRestored(eventId, { cleanup: "failed" }));
    });
  }

  if (network.mode === "scheduled-offline") {
    transportApplied = `offline for ${network.offlineDurationMs} ms after ${describeTrigger(network.trigger)} (context-scoped, then reconnect)`;
    const eventId = recorder.schedule({
      condition: "network-offline",
      trigger: network.trigger,
      measurements: [{ metric: "duration-ms", target: network.offlineDurationMs, observed: null }],
      origin: "expected-injection",
    });
    let offlineStartedAt: number | null = null;
    let reconnectTimer: NodeJS.Timeout | null = null;
    const reconnect = async (): Promise<void> => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (offlineStartedAt === null) {
        return;
      }
      const observed = now() - offlineStartedAt;
      offlineStartedAt = null;
      try {
        await context.setOffline(false);
        recorder.markRestored(eventId, {
          measurements: [{ metric: "duration-ms", target: network.offlineDurationMs, observed }],
        });
      } catch {
        recorder.markRestored(eventId, { cleanup: "failed" });
      }
    };
    triggers.onTrigger({
      trigger: network.trigger,
      callback: () => {
        if (resetDone) {
          return;
        }
        offlineStartedAt = now();
        void context.setOffline(true).then(() => {
          recorder.markFired(eventId);
          if (resetDone) {
            void reconnect();
            return;
          }
          reconnectTimer = setTimeout(() => void reconnect(), network.offlineDurationMs);
        });
      },
    });
    restorers.push(async () => {
      await reconnect();
      if (!recorder.isFired(eventId)) {
        recorder.markNotRequired(eventId);
      }
    });
  }

  return {
    transportApplied,
    async withoutShaping<T>(task: () => Promise<T>): Promise<T> {
      if (shape === null || unshape === null || resetDone) {
        return task();
      }
      await unshape();
      try {
        return await task();
      } finally {
        if (!resetDone) {
          await shape().catch(() => undefined);
        }
      }
    },
    cacheApplied: cachePolicy.httpCache === "disabled" ? "HTTP cache disabled, service workers blocked" : "HTTP cache default, service workers blocked",
    async reset(): Promise<void> {
      if (resetDone) {
        return;
      }
      resetDone = true;
      for (const restore of restorers.reverse()) {
        await restore().catch(() => undefined);
      }
    },
  };
}

function describeTrigger(trigger: ConditionTrigger): string {
  switch (trigger.kind) {
    case "after-step":
      return `step ${trigger.stepIndex}`;
    case "request":
    case "pending-request":
      return `${trigger.match.method} ${trigger.match.relativePath} #${trigger.match.occurrence}`;
  }
}
