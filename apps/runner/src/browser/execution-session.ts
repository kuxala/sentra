import os from "node:os";
import { trackRequestsInFlight } from "./step-targets";
import type { BrowserContext, CDPSession, Page, Request } from "playwright";
import type {
  BrowserProfile,
  ConditionEvent,
  ConditionSettingRecord,
  ConditionTrigger,
  FixtureDeclaration,
  ObservedError,
  ReproTarget,
  RunnerLabel,
  UserBehavior,
} from "@sentra/contracts";
import { ApiFaultController } from "./api-faults";
import { applyCompatToPage, hasCompatAxes, verifyCompat } from "./compat/session";
import type { CompatAxisResult, CompatSummary } from "./compat/session";
import type { ApiFaultRuleStatus } from "./api-faults";
import { ConditionEventRecorder } from "./condition-events";
import { applyCpuCondition } from "./cpu-conditions";
import { ErrorCapture } from "./error-capture";
import { buildRunnerLabel, describeScreenMismatch } from "./label";
import type { AppliedScreen } from "./label";
import { applyNetworkConditions } from "./network-conditions";
import { NetworkPolicy, ignoreClosedTarget } from "./network-policy";
import { installRedirectGuard } from "./redirect-guard";
import type { PolicyDenial, TargetPolicy } from "./network-policy";
import type { BrowserPool } from "./pool";
import { TriggerHub } from "./triggers";

export class ConditionNotAppliedError extends Error {
  constructor(reason: string) {
    super(`condition could not be applied: ${reason}`);
    this.name = "ConditionNotAppliedError";
  }
}

export interface OpenExecutionSessionParams extends TargetPolicy {
  pool: BrowserPool;
  sessionId: string;
  runId: string | null;
  attemptId: string;
  /** Null for sessions outside a plan (map, calibration, spikes). */
  executionKey: string | null;
  targetInstance: ReproTarget;
  baseUrl: string;
  profile: BrowserProfile;
  fixture: FixtureDeclaration;
  /** Saved login (`storageState`) the context starts from; absent starts signed out. */
  storageStatePath?: string;
  /** Short setup context (sign-in) that does not take a browser slot. */
  outsideSlots?: boolean;
}

/** Everything a closed execution leaves behind for P4 to persist. */
export interface ExecutionSummary {
  conditionEvents: ConditionEvent[];
  faultStatus: ApiFaultRuleStatus[];
  policyDenials: PolicyDenial[];
  errors: ObservedError[];
}

/**
 * One live execution: a fresh context holding exactly one page, the frozen profile applied, the origin
 * policy installed, and condition/error evidence collected. P4 drives `page` through its step executor.
 */
export interface ExecutionSession extends TargetPolicy {
  readonly sessionId: string;
  readonly runId: string | null;
  readonly attemptId: string;
  readonly executionKey: string | null;
  readonly targetInstance: ReproTarget;
  readonly baseUrl: string;
  readonly profile: BrowserProfile;
  readonly label: RunnerLabel;
  readonly conditions: ConditionSettingRecord[];
  readonly context: BrowserContext;
  readonly page: Page;
  /**
   * P6 compat axes applied at open (identity, fonts, input, scrollbar), null for profiles without them. Also
   * recorded per axis in `conditions`.
   */
  readonly compat: CompatSummary | null;
  /** Arms `after-step` triggers (API faults, scheduled offline). Call after each completed step. */
  stepCompleted(stepIndex: number): void;
  conditionEvents(): ConditionEvent[];
  /** Ordinary event creation for P4 (user actions): same recorder, same ids, same profile hash. */
  readonly recorder: ConditionEventRecorder;
  /**
   * Id of the `user-action` event scheduled at open for a non-normal user axis (null for `normal`). The step
   * executor marks it fired when it performs the declared behavior; an unfired one is `not-required` at close.
   */
  readonly userActionEventId: string | null;
  /** Calls `callback` once when the trigger is satisfied (immediately if it already is). Request counts run from open. */
  whenTriggered(params: { trigger: ConditionTrigger; callback: () => void }): void;
  faultStatus(): ApiFaultRuleStatus[];
  policyDenials(): PolicyDenial[];
  /** Errors captured since the last drain. */
  drainErrors(): ObservedError[];
  /**
   * Throttled profiles only, once per session: loads `url` with shaping lifted so a cold dev server compiles the
   * page before the measured run. Best effort; page errors raised by the warm-up are discarded.
   */
  warmUp(params: WarmUpParams): Promise<void>;
  /** Resolves once no request of this page is in flight for a short quiet window, or at `deadlineAt`. */
  waitForNetworkQuiet(params: WaitForNetworkQuietParams): Promise<NetworkQuietResult>;
  /** Restores every condition, closes the context and frees the slot. Idempotent. */
  close(): Promise<ExecutionSummary>;
}

export interface WarmUpParams {
  url: string;
}

const WARM_UP_TIMEOUT_MS = 60_000;

export interface WaitForNetworkQuietParams {
  deadlineAt: number;
}

export interface NetworkQuietResult {
  quiet: boolean;
  pendingRequests: number;
}

const NETWORK_QUIET_WINDOW_MS = 250;
const NETWORK_QUIET_POLL_MS = 20;

interface WaitForQuietParams {
  page: Page;
  inFlight: Set<Request>;
  deadlineAt: number;
}

async function waitForQuiet({ page, inFlight, deadlineAt }: WaitForQuietParams): Promise<NetworkQuietResult> {
  let quietSince: number | null = null;
  while (Date.now() < deadlineAt && !page.isClosed()) {
    const now = Date.now();
    if (inFlight.size > 0) {
      quietSince = null;
    } else if (quietSince === null) {
      quietSince = now;
    } else if (now - quietSince >= NETWORK_QUIET_WINDOW_MS) {
      return { quiet: true, pendingRequests: 0 };
    }
    const remainingToDeadline = deadlineAt - now;
    const remainingToQuiet = quietSince === null ? NETWORK_QUIET_POLL_MS : NETWORK_QUIET_WINDOW_MS - (now - quietSince);
    const sleepMs = Math.max(1, Math.min(NETWORK_QUIET_POLL_MS, remainingToDeadline, remainingToQuiet));
    await new Promise((resolve) => setTimeout(resolve, sleepMs));
  }
  return { quiet: inFlight.size === 0, pendingRequests: inFlight.size };
}

function describeUserBehavior(user: UserBehavior): string {
  switch (user.kind) {
    case "normal":
      return "normal";
    case "repeat-action":
      return `${user.action} x${user.count}, ${user.intervalMs} ms apart`;
    case "refresh-while-pending":
      return "refresh while a request is pending";
    case "back-while-pending":
      return "back while a request is pending";
  }
}

function describeNetwork(profile: BrowserProfile): string {
  const { network } = profile;
  switch (network.mode) {
    case "normal":
      return "normal";
    case "throttled":
      return `${network.addedLatencyMs} ms latency, ${network.downloadKbitPerSecond} kbit/s down, ${network.uploadKbitPerSecond} kbit/s up`;
    case "scheduled-offline":
      return `offline for ${network.offlineDurationMs} ms at a recorded trigger`;
  }
}

function describeApiRules(profile: BrowserProfile): string {
  if (profile.apiRules.length === 0) {
    return "none";
  }
  return profile.apiRules
    .map((rule) => `${rule.id}: ${rule.fault.kind} on ${rule.match.method} ${rule.match.relativePath} #${rule.match.occurrence}`)
    .join("; ");
}

/** A compat axis with any piece lacking host control is recorded `not-applied`, the missing pieces as its reason. */
function compatConditionRecord(result: CompatAxisResult): ConditionSettingRecord {
  const { axis, requested, applied, notApplied } = result;
  return notApplied.length === 0
    ? { axis, requested, applied, status: "applied" }
    : { axis, requested, applied, status: "not-applied", reason: notApplied.join("; ") };
}

/**
 * Reads the emulated screen back from a blank page that declares a device-width viewport, so the value is the
 * emulation setting itself (a mobile context lays out at 980 CSS px without that meta tag, like a real phone).
 */
async function readBackScreen(page: Page): Promise<AppliedScreen> {
  await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">');
  return page.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    maxTouchPoints: navigator.maxTouchPoints,
    pointerCoarse: window.matchMedia("(pointer: coarse)").matches,
  }));
}

export async function openExecutionSession(params: OpenExecutionSessionParams): Promise<ExecutionSession> {
  const { pool, profile, fixture, baseUrl, attemptId } = params;
  const pooled = await pool.openContext({ profile, attemptId, storageStatePath: params.storageStatePath, outsideSlots: params.outsideSlots === true });
  const { context } = pooled;
  const restorers: Array<() => Promise<void>> = [];
  let closed = false;
  let summary: ExecutionSummary | null = null;

  const recorder = new ConditionEventRecorder({
    executionKey: params.executionKey ?? attemptId,
    attemptId,
    profileHash: profile.resolvedHash,
  });
  const triggers = new TriggerHub();
  let lastCompletedStep = 0;
  let primaryPage: Page | null = null;
  const shapedOrSlowed = profile.network.mode === "throttled" || profile.cpuSlowdownRate !== null;
  const compatActive = hasCompatAxes(profile);
  let compat: CompatSummary | null = null;

  context.on("page", (page) => {
    pool.pageOpened();
    page.on("close", () => pool.pageClosed());
    if (primaryPage === null) {
      primaryPage = page;
      return;
    }
    if (compatActive) {
      // Best effort: a popup may already have started loading before this override lands.
      void context.newCDPSession(page).then((popupCdp) => applyCompatToPage({ cdp: popupCdp, profile })).catch(ignoreClosedTarget);
    }
    if (shapedOrSlowed) {
      recorder.recordInstant({
        condition: "unshaped-page",
        trigger: { kind: "after-step", stepIndex: lastCompletedStep },
        measurements: [],
        origin: "unexpected-error",
        cleanup: "not-required",
      });
      void page.close().catch(ignoreClosedTarget);
    }
  });

  const closeAll = async (): Promise<ExecutionSummary> => {
    if (summary !== null) {
      return summary;
    }
    closed = true;
    for (const restore of restorers.reverse()) {
      await restore().catch(() => undefined);
    }
    await pooled.close();
    summary = {
      conditionEvents: recorder.list(),
      faultStatus: faults === null ? [] : faults.status(),
      policyDenials: policy === null ? [] : policy.denials(),
      errors: errors === null ? [] : errors.all(),
    };
    return summary;
  };

  let policy: NetworkPolicy | null = null;
  let faults: ApiFaultController | null = null;
  let errors: ErrorCapture | null = null;

  try {
    const targetOrigin = new URL(baseUrl).origin;
    const policyParams = { context, targetOrigin, fixture, targetMode: params.targetMode, allowWrites: params.allowWrites, extraOrigins: params.extraOrigins, allowLocalWrites: params.allowLocalWrites };
    const faultParams = { context, rules: profile.apiRules, fixture, recorder, triggers, targetMode: params.targetMode, targetOrigin };
    // Playwright runs the newest handler first. In public mode the write guard must see a request before a
    // fault could fulfill it, so the policy is installed after the faults; local mode keeps faults innermost.
    if (params.targetMode === "public") {
      faults = await ApiFaultController.install(faultParams);
      policy = await NetworkPolicy.install(policyParams);
    } else {
      policy = await NetworkPolicy.install(policyParams);
      faults = await ApiFaultController.install(faultParams);
    }
    const faultController = faults;
    const networkPolicy = policy;
    restorers.push(() => faultController.reset());
    // Registered last, so it runs first: counts the request, arming triggers before faults evaluate it.
    await context.route("**/*", (route) => {
      const request = route.request();
      triggers.requestObserved({ method: request.method(), relativePath: new URL(request.url()).pathname });
      return route.fallback().catch(ignoreClosedTarget);
    });

    const page = await context.newPage();
    trackRequestsInFlight({ page });
    const inFlight = new Set<Request>();
    page.on("request", (request) => inFlight.add(request));
    page.on("requestfinished", (request) => inFlight.delete(request));
    page.on("requestfailed", (request) => inFlight.delete(request));
    const cdp: CDPSession = await context.newCDPSession(page);
    errors = new ErrorCapture({ page, injection: faults, denials: networkPolicy });
    // One CDP session: compat, then Fetch, then Network, then CPU. Parallel sends race Fetch.enable against Network.enable.
    compat = compatActive ? await applyCompatToPage({ cdp, profile }) : null;
    await installRedirectGuard({
      context,
      cdp,
      primaryPage: page,
      targetMode: params.targetMode,
      allowWrites: params.allowWrites,
      extraOrigins: params.extraOrigins,
      allowLocalWrites: params.allowLocalWrites,
      policy: networkPolicy,
      targetOrigin,
      fixture,
    });
    const network = await applyNetworkConditions({ context, cdp, profile, recorder, triggers });
    restorers.push(() => network.reset());
    const cpu = await applyCpuCondition({ cdp, profile, recorder });
    restorers.push(() => cpu.reset());

    if (compatActive) {
      const verification = await verifyCompat({ page, cdp, profile, browserVersion: pooled.engineVersion });
      if (verification.status === "blocked") {
        throw new ConditionNotAppliedError(`compat ${verification.reason}`);
      }
      compat?.applied.push(`read back: ${verification.readBack.join(", ")}`);
    }
    const appliedScreen = await readBackScreen(page);
    const mismatch = describeScreenMismatch({ profile, appliedScreen });
    if (mismatch !== null) {
      throw new ConditionNotAppliedError(`screen ${mismatch}`);
    }
    const label = buildRunnerLabel({
      profile,
      browserName: pooled.browserName,
      browserVersion: pooled.engineVersion,
      launchMode: pooled.launchMode,
      hostOs: `${os.platform()} ${os.release()} ${os.arch()}`,
      appliedScreen,
    });

    const { viewport, deviceScaleFactor, touch } = profile.screen;
    const userText = describeUserBehavior(profile.user);
    const conditions: ConditionSettingRecord[] = [
      {
        axis: "screen",
        requested: `${viewport.width}x${viewport.height} @${deviceScaleFactor}x ${touch ? "touch" : "mouse"}`,
        applied: `${appliedScreen.innerWidth}x${appliedScreen.innerHeight} @${appliedScreen.devicePixelRatio}x, maxTouchPoints ${appliedScreen.maxTouchPoints} (read back from the page)`,
      },
      { axis: "network", requested: describeNetwork(profile), applied: network.transportApplied ?? "normal" },
      {
        axis: "api",
        requested: describeApiRules(profile),
        applied: profile.apiRules.length === 0 ? "none" : params.targetMode === "public" ? "armed on the configured origin, browser-local interception" : `armed on fixture ${fixture.declared ? fixture.fixtureId : "none"}, context-scoped`,
      },
      profile.user.kind === "normal"
        ? { axis: "user", requested: userText, applied: userText }
        : {
            axis: "user",
            requested: userText,
            applied: null,
            status: "armed",
            reason: "configured at open; executed by the step executor when the declared action runs",
          },
      { axis: "cpu", requested: profile.cpuSlowdownRate === null ? "off" : `${profile.cpuSlowdownRate}x`, applied: cpu.applied ?? "off" },
      { axis: "cache", requested: profile.cachePolicy.httpCache, applied: network.cacheApplied },
      ...(compat === null ? [] : compat.axes.map(compatConditionRecord)),
    ];

    let userActionEventId: string | null = null;
    if (profile.user.kind !== "normal") {
      const eventId = recorder.schedule({
        condition: "user-action",
        trigger: profile.user.trigger,
        measurements: [],
        origin: "expected-injection",
      });
      userActionEventId = eventId;
      restorers.push(async () => {
        if (recorder.isFired(eventId)) {
          recorder.markRestored(eventId);
        } else {
          recorder.markNotRequired(eventId);
        }
      });
    }

    let warmedUp = false;
    const session: ExecutionSession = {
      sessionId: params.sessionId,
      targetMode: params.targetMode,
      runId: params.runId,
      attemptId,
      executionKey: params.executionKey,
      targetInstance: params.targetInstance,
      baseUrl,
      profile,
      label,
      conditions,
      context,
      page,
      compat,
      recorder,
      userActionEventId,
      whenTriggered: ({ trigger, callback }) => triggers.onTrigger({ trigger, callback }),
      stepCompleted(stepIndex: number): void {
        lastCompletedStep = Math.max(lastCompletedStep, stepIndex);
        triggers.stepCompleted(stepIndex);
      },
      conditionEvents: () => recorder.list(),
      faultStatus: () => faultController.status(),
      policyDenials: () => networkPolicy.denials(),
      drainErrors: () => errors?.drain() ?? [],
      async warmUp({ url }: WarmUpParams): Promise<void> {
        if (warmedUp || profile.network.mode !== "throttled") {
          return;
        }
        warmedUp = true;
        await network.withoutShaping(() => page.goto(url, { waitUntil: "load", timeout: WARM_UP_TIMEOUT_MS }).catch(ignoreClosedTarget));
        errors?.drain();
      },
      waitForNetworkQuiet: ({ deadlineAt }) => waitForQuiet({ page, inFlight, deadlineAt }),
      close: closeAll,
    };
    return session;
  } catch (error) {
    if (!closed) {
      await closeAll().catch(() => undefined);
    }
    throw error;
  }
}
