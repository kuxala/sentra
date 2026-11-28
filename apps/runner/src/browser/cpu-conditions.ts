import type { CDPSession } from "playwright";
import type { BrowserProfile } from "@sentra/contracts";
import type { ConditionEventRecorder } from "./condition-events";

export interface ApplyCpuConditionParams {
  cdp: CDPSession;
  profile: BrowserProfile;
  recorder: ConditionEventRecorder;
}

export interface CpuConditionHandle {
  /** null when CPU slowdown is off (the default). */
  applied: string | null;
  reset(): Promise<void>;
}

export class CpuUnsupportedError extends Error {
  constructor(engine: string) {
    super(`CPU slowdown is Chromium-only; engine ${engine} cannot apply it`);
    this.name = "CpuUnsupportedError";
  }
}

/**
 * Optional Chromium main-thread slowdown via CDP `Emulation.setCPUThrottlingRate`, per page (P0). An
 * approximation of a slower CPU for renderer JavaScript, never a hardware or device equivalent. Off by default.
 */
export async function applyCpuCondition({ cdp, profile, recorder }: ApplyCpuConditionParams): Promise<CpuConditionHandle> {
  const rate = profile.cpuSlowdownRate;
  if (rate === null) {
    return { applied: null, reset: async () => undefined };
  }
  if (profile.engine !== "chromium") {
    throw new CpuUnsupportedError(profile.engine);
  }
  const eventId = recorder.schedule({
    condition: "cpu-slowdown",
    trigger: { kind: "after-step", stepIndex: 0 },
    measurements: [],
    origin: "expected-injection",
  });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  recorder.markFired(eventId);
  let resetDone = false;
  return {
    applied: `${rate}x main-thread slowdown (CDP, page-scoped approximation)`,
    async reset(): Promise<void> {
      if (resetDone) {
        return;
      }
      resetDone = true;
      try {
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
        recorder.markRestored(eventId);
      } catch {
        recorder.markRestored(eventId, { cleanup: "failed" });
      }
    },
  };
}
