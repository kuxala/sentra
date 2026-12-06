import { writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { Page } from "playwright";
import type {
  ActionTarget,
  ConditionEvent,
  ConditionSettingRecord,
  ConditionTrigger,
  ModelUsage,
  ObservedError,
  Point,
  ReproTarget,
  ScenarioAction,
  ScreenshotRecord,
  StepAgent,
  StepHealing,
  StepLogEntry,
  StepPurpose,
  Viewport,
} from "@sentra/contracts";
import type { RunPaths } from "../run/run-folder";
import { resolveScreenshotLocation, writeScreenshotExclusive } from "../run/screenshots";
import { appendStepLogEntry } from "../run/step-log";
import { pressKey } from "./compat/input";
import type { ExecutionSession } from "./execution-session";
import { PUBLIC_WRITE_BLOCKED } from "./network-policy";
import type { PolicyDenial } from "./network-policy";
import { redactText, redactUrl } from "./redact";
import {
  DESCRIBED_TARGET_BUDGET_MS,
  locatorCenter,
  locatorForTarget,
  readAccessibilitySnapshot,
  readTitle,
  resolveClickPoint,
  resolveUniqueTarget,
  waitForAccessibleTarget,
  waitForExpectation,
} from "./step-targets";
import { healClick, runnerHealingPage } from "./vision-heal";
import { resolveAccountText } from "../run/repo-config";
import type { VisionAvailability, VisionHealing } from "./vision-heal";

/**
 * Shared step executor for agent commands, scenario execution, mapping, visual checks and repro/verification.
 * One call = one action = exactly one `steps.jsonl` line and one screenshot (or a recorded capture failure, or a
 * by-design skip when the caller asked for `screenshot: "on-failure"` and the step neither failed nor missed its expectation).
 * No model-side browser access: callers only pass typed actions.
 */

const SCREENSHOT_TIMEOUT_MS = 10_000;
const MAX_ERROR_CHARS = 500;

export type ScreenshotCapture = (params: { page: Page }) => Promise<Buffer>;

export const capturePagePng: ScreenshotCapture = ({ page }) => page.screenshot({ type: "png", timeout: SCREENSHOT_TIMEOUT_MS });

const THUMB_WIDTH = 480;
/** A full-page thumbnail is cropped from the top at this many times the thumb width, so the report grid stays compact. */
const THUMB_MAX_HEIGHT_RATIO = 2;
/** WebP encodes at most 16383 px per side; taller full-page captures are scaled down to fit. */
const WEBP_MAX_DIMENSION = 16383;
const PNG_HEADER_BYTES = 24;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface PixelSize {
  width: number;
  height: number;
}

/** Width/height from the PNG IHDR chunk; null when the buffer is not a PNG. */
function readPngSize({ data }: { data: Buffer }): PixelSize | null {
  if (data.length < PNG_HEADER_BYTES || !data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return null;
  }
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

interface WriteReportImagesParams {
  page: Page;
  pngPath: string;
  /** Pixel size of the captured PNG; a taller-than-viewport image is a full-page capture. Null when unreadable. */
  pngSize: PixelSize | null;
  /** Failed steps also get the full-size WebP; passing evidence only needs the thumbnail. */
  failed: boolean;
}

/** Report-ready images next to the PNG (`.thumb` JPEG 480 px, `.full` WebP), so the report never re-encodes. Best effort. */
async function writeReportImages({ page, pngPath, pngSize, failed }: WriteReportImagesParams): Promise<void> {
  try {
    const viewport = page.viewportSize();
    if (viewport === null) {
      return;
    }
    const cdp = await page.context().newCDPSession(page);
    try {
      const clip = { x: 0, y: 0, width: viewport.width, height: viewport.height };
      const thumbScale = Math.min(1, THUMB_WIDTH / viewport.width);
      // The PNG is `devicePixelRatio` times the CSS size, so its CSS height follows from the width ratio.
      const capturedCssHeight = pngSize === null || pngSize.width === 0 ? viewport.height : (pngSize.height * viewport.width) / pngSize.width;
      const fullPage = capturedCssHeight > viewport.height + 1;
      const thumbClip = fullPage ? { ...clip, height: Math.min(Math.ceil(capturedCssHeight), Math.floor((THUMB_WIDTH * THUMB_MAX_HEIGHT_RATIO) / thumbScale)) } : clip;
      const thumb = await cdp.send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 60,
        clip: { ...thumbClip, scale: thumbScale },
        ...(fullPage ? { captureBeyondViewport: true } : {}),
      });
      await writeFile(`${pngPath}.thumb`, Buffer.from(thumb.data, "base64"));
      if (failed) {
        const fullClip = fullPage ? { ...clip, height: Math.ceil(capturedCssHeight) } : clip;
        const fullScale = Math.min(1, Math.floor((WEBP_MAX_DIMENSION / fullClip.height) * 1e6) / 1e6);
        const full = await cdp.send("Page.captureScreenshot", {
          format: "webp",
          quality: 72,
          clip: { ...fullClip, scale: fullScale },
          ...(fullPage ? { captureBeyondViewport: true } : {}),
        });
        await writeFile(`${pngPath}.full`, Buffer.from(full.data, "base64"));
      }
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  } catch {
    // The report falls back to encoding the PNG itself.
  }
}

/** Who is acting. The harness (not a model) decides `inRepro`. */
export interface StepIdentity {
  runId: string;
  agent: StepAgent;
  scenarioId: string | null;
  executionKey: string | null;
  /** Findings/screenshot key; null for crawl and calibration. */
  scenarioKey: string | null;
  purpose: StepPurpose;
  attemptId: string;
  bugId: string | undefined;
  targetInstance: ReproTarget;
  inRepro: boolean;
}

/** Model attribution. Nulls stay null: usage is recorded only when the caller passes it. */
export interface StepCaller {
  modelLabel: string | null;
  usage: ModelUsage;
}

export interface ExecuteStepParams {
  /** Set by the executor when capturing evidence of a failed step; callers leave it out. */
  screenshotFailed?: boolean;
  session: ExecutionSession;
  paths: RunPaths;
  identity: StepIdentity;
  action: ScenarioAction;
  caller: StepCaller;
  /** Shared action deadline (default 10 s from the run limits). Covers the action, settling and the expectation. */
  actionTimeoutMs: number;
  /** The run's configured app URL; transport URLs on other instances map back to its origin for the canonical URL. */
  canonicalBaseUrl: string;
  /** `none` for a step that must not wait out a pending request (overlapping user actions follow). */
  settle: "full" | "none";
  /** Test seam for a forced capture failure. */
  captureScreenshot?: ScreenshotCapture;
  /** The run's local vision server; absent for callers that had none (crawl, dashboard step). */
  vision?: VisionAvailability;
  /** `on-failure` captures only when the step errors or misses its expectation. Absent means `always`. */
  screenshot?: StepScreenshotMode;
}

export type StepScreenshotMode = "always" | "on-failure";

export interface StepExecution {
  entry: StepLogEntry;
  title: string;
  /** Page data, bracketed as untrusted. */
  snapshot: string;
  /** `unshaped-page` events of this session (a shaped/CPU profile opened an extra page); the execution is BLOCKED. */
  unshapedPageEventIds: string[];
}

interface StepSessionState {
  nextStepIndex: number;
  denialCursor: number;
  eventFingerprints: Map<string, string>;
  lastGoodUrl: string | null;
  lastActionKind: ScenarioAction["kind"] | null;
  chain: Promise<unknown>;
}

interface ActionResult {
  errorText: string | null;
  clickPoint: Point | null;
  navigationAttempted: boolean;
}

const SETTLE_BEFORE_OPEN_MS = 5_000;
const NAVIGATION_KINDS: ReadonlySet<ScenarioAction["kind"]> = new Set<ScenarioAction["kind"]>(["open", "back", "reload"]);
/** A full page load on a dev server with every slot loading at once needs more than a 3 s interaction budget. */
const NAVIGATION_FLOOR_MS = 10_000;
const SETTLE_BEFORE_OPEN_KINDS: ReadonlySet<ScenarioAction["kind"]> = new Set<ScenarioAction["kind"]>(["click", "press"]);

/** A run with no vision config: healing records `unavailable`, never a fake success. */
const NO_VISION: VisionAvailability = { url: null, unavailableReason: null };

function describeError({ error, actionTimeoutMs }: { error: unknown; actionTimeoutMs: number }): string {
  const message = error instanceof Error ? (error.message.split("\n")[0] ?? error.name) : String(error);
  const prefix = error instanceof Error && error.name === "TimeoutError" ? `exceeded the ${actionTimeoutMs} ms action deadline: ` : "";
  const text = redactText(`${prefix}${message}`);
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}...` : text;
}

/** Same bound as `describeError`, for a message composed from more than one failure. */
function clipError({ text }: { text: string }): string {
  const clean = redactText(text);
  return clean.length > MAX_ERROR_CHARS ? `${clean.slice(0, MAX_ERROR_CHARS)}...` : clean;
}

function isHttpUrl(value: string): boolean {
  return value.startsWith("http://") || value.startsWith("https://");
}

/** Same path on the run's canonical origin; unchanged when the page is not on the transport origin. */
function canonicalUrlFor({ transportUrl, session, canonicalBaseUrl }: { transportUrl: string; session: ExecutionSession; canonicalBaseUrl: string }): string {
  const url = new URL(transportUrl);
  if (url.origin !== new URL(session.baseUrl).origin) {
    return url.toString();
  }
  const canonical = new URL(canonicalBaseUrl);
  url.protocol = canonical.protocol;
  url.host = canonical.host;
  return url.toString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function pointerClick({ page, point, touch }: { page: Page; point: Point; touch: boolean }): Promise<void> {
  if (touch) {
    await page.touchscreen.tap(point.x, point.y);
  } else {
    await page.mouse.click(point.x, point.y);
  }
}

async function pointerDoubleClick({ page, point, touch }: { page: Page; point: Point; touch: boolean }): Promise<void> {
  if (touch) {
    await page.touchscreen.tap(point.x, point.y);
    await page.touchscreen.tap(point.x, point.y);
  } else {
    await page.mouse.dblclick(point.x, point.y);
  }
}

/** Resolves when the trigger is satisfied (true) or the deadline passes (false). */
function awaitTrigger({ session, trigger, deadlineAt }: { session: ExecutionSession; trigger: ConditionTrigger; deadlineAt: number }): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    }, Math.max(1, deadlineAt - Date.now()));
    session.whenTriggered({
      trigger,
      callback: () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      },
    });
  });
}

export class StepExecutor {
  private readonly states = new Map<string, StepSessionState>();
  /** Healed steps per run (Decision 9 cap), keyed by run id so it survives session close within a run. */
  private readonly healedStepsByRun = new Map<string, number>();

  /** Drops per-session bookkeeping after the session closed. */
  forget({ sessionId }: { sessionId: string }): void {
    this.states.delete(sessionId);
  }

  /** Steps of one session run strictly in order, so indexes and screenshots never interleave. */
  execute(params: ExecuteStepParams): Promise<StepExecution> {
    const state = this.stateFor({ sessionId: params.session.sessionId });
    const run = state.chain.then(() => this.executeOne({ params, state }));
    state.chain = run.catch(() => undefined);
    return run;
  }

  private stateFor({ sessionId }: { sessionId: string }): StepSessionState {
    let state = this.states.get(sessionId);
    if (state === undefined) {
      state = { nextStepIndex: 0, denialCursor: 0, eventFingerprints: new Map(), lastGoodUrl: null, lastActionKind: null, chain: Promise.resolve() };
      this.states.set(sessionId, state);
    }
    return state;
  }

  private async executeOne({ params, state }: { params: ExecuteStepParams; state: StepSessionState }): Promise<StepExecution> {
    const { session, paths, identity, action, caller, actionTimeoutMs } = params;
    const { page } = session;
    if (action.kind === "open" && state.lastActionKind !== null && SETTLE_BEFORE_OPEN_KINDS.has(state.lastActionKind)) {
      await session.waitForNetworkQuiet({ deadlineAt: Date.now() + Math.min(SETTLE_BEFORE_OPEN_MS, actionTimeoutMs) });
    }
    if (action.kind === "open") {
      const warmTarget = new URL(action.path, session.baseUrl);
      if (warmTarget.origin === new URL(session.baseUrl).origin) {
        await session.warmUp({ url: warmTarget.toString() });
      }
    }
    state.lastActionKind = action.kind;
    const startedAt = new Date();
    const startedMs = Date.now();
    const deadlineAt = startedMs + (NAVIGATION_KINDS.has(action.kind) ? Math.max(actionTimeoutMs, NAVIGATION_FLOOR_MS) : actionTimeoutMs);
    const stepIndex = state.nextStepIndex;
    state.nextStepIndex += 1;
    const touch = session.profile.screen.touch;
    const viewport = session.profile.screen.viewport;

    const result = await this.performAction({ params, deadlineAt, touch, viewport });
    const attemptError = result.errorText;
    let errorText = attemptError;

    // Decision 6: one vision attempt after a failed click target, before the expectation and the evidence.
    const healed = await this.maybeHeal({ params, attemptError, touch, viewport });
    const healedClickPoint = healed?.clickPoint ?? null;
    if (healedClickPoint !== null) {
      result.clickPoint = healedClickPoint;
      if (params.settle === "full") {
        await page.waitForLoadState("load", { timeout: Math.max(1, deadlineAt - Date.now()) }).catch(() => undefined);
      }
    }

    if (attemptError === null && params.settle === "full" && action.kind !== "snapshot" && action.kind !== "check" && action.kind !== "condition-trigger" && action.kind !== "open") {
      await page.waitForLoadState("load", { timeout: Math.max(1, deadlineAt - Date.now()) }).catch(() => undefined);
    }

    const expectation = action.expectation;
    let expectationMet: boolean | null = null;
    if (expectation !== undefined) {
      if (attemptError !== null && healedClickPoint === null && action.kind !== "check") {
        expectationMet = false;
      } else if (params.settle === "none") {
        const verdict = await waitForExpectation({ page, expectation, deadlineAt: Date.now() });
        expectationMet = verdict.met;
      } else {
        const verdict = await waitForExpectation({ page, expectation, deadlineAt });
        expectationMet = verdict.met;
      }
    }
    // A healed step passes only when its own expectation holds; the original failure is never erased silently.
    if (healedClickPoint !== null) {
      errorText =
        expectationMet === false
          ? clipError({ text: `${attemptError}; a healed click at ${healedClickPoint.x},${healedClickPoint.y} did not meet the expectation` })
          : null;
    }
    const durationMs = Date.now() - startedMs;

    const pageUrl = page.isClosed() ? "" : page.url();
    const onHttpPage = isHttpUrl(pageUrl);
    if (onHttpPage) {
      state.lastGoodUrl = pageUrl;
    }
    const navigationSucceeded = onHttpPage && !(result.navigationAttempted && errorText !== null);
    const transportSource = onHttpPage ? pageUrl : (state.lastGoodUrl ?? session.baseUrl);
    const transportUrl = redactUrl(transportSource);
    const currentUrl = navigationSucceeded ? canonicalUrlFor({ transportUrl, session, canonicalBaseUrl: params.canonicalBaseUrl }) : null;

    const wantsScreenshot = params.screenshot !== "on-failure" || errorText !== null || expectationMet === false;
    const screenshot: ScreenshotRecord = wantsScreenshot ? await this.captureEvidence({ params: { ...params, screenshotFailed: errorText !== null || expectationMet === false }, stepIndex }) : { status: "skipped" };
    if (screenshot.status === "failed") {
      errorText = errorText === null ? `screenshot capture failed: ${screenshot.reason}` : `${errorText}; screenshot capture failed: ${screenshot.reason}`;
    }

    const title = page.isClosed() ? "" : await readTitle({ page });
    const snapshot = page.isClosed() ? "" : await readAccessibilitySnapshot({ page });

    const events = session.conditionEvents();
    const unshapedPageEventIds = events.filter((event) => event.condition === "unshaped-page").map((event) => event.id);
    const changed = this.changedEvents({ state, events });
    const freshDenials = this.freshDenials({ state, session });
    // A live site's write was stopped by policy: that is evidence on the step and blocks the execution,
    // never a product failure.
    const publicWriteBlocked = freshDenials.some((denial) => denial.reason === "public-write");
    const errors: ObservedError[] = [...session.drainErrors(), ...this.denialErrors({ denials: freshDenials }), ...this.unshapedErrors({ changed })];

    const entry: StepLogEntry = {
      runId: identity.runId,
      sessionId: session.sessionId,
      agent: identity.agent,
      engine: session.profile.engine,
      profile: { id: session.profile.id, revision: session.profile.revision, resolvedHash: session.profile.resolvedHash },
      scenarioId: identity.scenarioId,
      executionKey: identity.executionKey,
      conditions: this.conditionRecords({ session }),
      conditionEventIds: changed.map((event) => event.id),
      errors,
      scenarioKey: identity.scenarioKey,
      purpose: identity.purpose,
      attemptId: identity.attemptId,
      ...(identity.bugId === undefined ? {} : { bugId: identity.bugId }),
      targetInstance: identity.targetInstance,
      currentUrl,
      transportUrl,
      navigationSucceeded,
      stepIndex,
      timestamp: startedAt.toISOString(),
      actionKind: action.kind,
      instruction: action.instruction,
      ...(this.targetOf({ action }) === undefined ? {} : { target: this.targetOf({ action }) }),
      viewport,
      clickPoint: result.clickPoint,
      modelLabel: caller.modelLabel,
      ...(expectation === undefined ? {} : { expectation }),
      expectationMet,
      screenshot,
      durationMs,
      inputTokens: caller.usage.inputTokens,
      outputTokens: caller.usage.outputTokens,
      costUsd: caller.usage.costUsd,
      inRepro: identity.inRepro,
      ...(healed === undefined ? {} : { healing: healed.healing }),
      ...(publicWriteBlocked ? { blockedReason: PUBLIC_WRITE_BLOCKED } : {}),
      errorText,
    };
    await appendStepLogEntry({ path: paths.stepsJsonl, entry });
    session.stepCompleted(stepIndex);
    return { entry, title, snapshot, unshapedPageEventIds };
  }

  private targetOf({ action }: { action: ScenarioAction }): ActionTarget | undefined {
    switch (action.kind) {
      case "click":
      case "double-click":
      case "repeat-click":
      case "type":
        return action.target;
      default:
        return undefined;
    }
  }

  private conditionRecords({ session }: { session: ExecutionSession }): ConditionSettingRecord[] {
    const userEventId = session.userActionEventId;
    const executed = userEventId !== null && session.conditionEvents().some((event) => event.id === userEventId && event.firedAt !== null);
    return session.conditions.map((record) =>
      record.axis === "user" && record.status === "armed" && executed
        ? { axis: "user", requested: record.requested, applied: record.requested, status: "applied", reason: "executed by the step executor" }
        : record,
    );
  }

  /** Events whose scheduled/fired/restored state changed since the previous step of this session. */
  private changedEvents({ state, events }: { state: StepSessionState; events: ConditionEvent[] }): ConditionEvent[] {
    const changed: ConditionEvent[] = [];
    for (const event of events) {
      const fingerprint = `${event.firedAt ?? "-"}|${event.restoredAt ?? "-"}|${event.cleanup}`;
      if (state.eventFingerprints.get(event.id) !== fingerprint) {
        state.eventFingerprints.set(event.id, fingerprint);
        changed.push(event);
      }
    }
    return changed;
  }

  private freshDenials({ state, session }: { state: StepSessionState; session: ExecutionSession }): PolicyDenial[] {
    const denials = session.policyDenials();
    const fresh = denials.slice(state.denialCursor);
    state.denialCursor = denials.length;
    return fresh;
  }

  private denialErrors({ denials }: { denials: PolicyDenial[] }): ObservedError[] {
    return denials.map((denial) => ({
      kind: "request",
      text: redactText(`blocked by origin policy (${denial.reason}): ${denial.method} ${denial.url}`),
      injected: false,
    }));
  }

  private unshapedErrors({ changed }: { changed: ConditionEvent[] }): ObservedError[] {
    return changed
      .filter((event) => event.condition === "unshaped-page")
      .map((event) => ({
        kind: "page",
        text: `extra page opened during a shaped or CPU-slowed profile and closed (condition event ${event.id}); this execution cannot be tested under the profile`,
        injected: false,
      }));
  }

  private async captureEvidence({ params, stepIndex }: { params: ExecuteStepParams; stepIndex: number }): Promise<ScreenshotRecord> {
    const { session, paths, identity } = params;
    const resolved = resolveScreenshotLocation({
      paths,
      scenarioKey: identity.scenarioKey,
      purpose: identity.purpose,
      attemptId: identity.attemptId,
      stepIndex,
      bugId: identity.bugId,
    });
    if (!resolved.ok) {
      return { status: "failed", reason: resolved.reason };
    }
    if (session.page.isClosed()) {
      return { status: "failed", reason: "page is closed" };
    }
    try {
      const capture = params.captureScreenshot ?? capturePagePng;
      const data = await capture({ page: session.page });
      const path = await writeScreenshotExclusive({ location: resolved.location, data });
      await writeReportImages({ page: session.page, pngPath: isAbsolute(path) ? path : join(params.paths.runFolder, path), pngSize: readPngSize({ data }), failed: params.screenshotFailed === true });
      return { status: "captured", path };
    } catch (error) {
      return { status: "failed", reason: describeError({ error, actionTimeoutMs: SCREENSHOT_TIMEOUT_MS }) };
    }
  }

  /**
   * Decision 6: healing applies only to a `click` whose target could not be resolved (`clickText`
   * compiles to the same kind) and to `clickOn`. Navigation failures (`open`/`back`/`reload`) never
   * reach this path, and an unmet `expect` never sets `errorText` before it.
   * At most one attempt per step; the per-run cap lives in `healedStepsByRun`.
   */
  private async maybeHeal({
    params,
    attemptError,
    touch,
    viewport,
  }: {
    params: ExecuteStepParams;
    attemptError: string | null;
    touch: boolean;
    viewport: Viewport;
  }): Promise<VisionHealing | undefined> {
    const { session, action, identity } = params;
    if (attemptError === null || action.kind !== "click" || action.target.by === "point") {
      return undefined;
    }
    const trigger: StepHealing["trigger"] = action.target.by === "described" ? "click-on" : "click-failed";
    const runKey = session.runId ?? identity.runId;
    const healedStepsInRun = this.healedStepsByRun.get(runKey) ?? 0;
    const outcome = await healClick({
      page: runnerHealingPage({ page: session.page }),
      target: action.target,
      trigger,
      vision: params.vision ?? NO_VISION,
      viewport,
      healedStepsInRun,
    });
    if (outcome.clickPoint === null) {
      return outcome;
    }
    try {
      await pointerClick({ page: session.page, point: outcome.clickPoint, touch });
    } catch (error) {
      // The model found the target but the browser refused the click, so nothing was healed and the
      // step still fails. The note keeps the reason; no healed step is counted.
      return {
        healing: {
          ...outcome.healing,
          outcome: "not-found",
          clickPoint: null,
          note: `the healed point could not be clicked: ${describeError({ error, actionTimeoutMs: params.actionTimeoutMs })}`,
        },
        clickPoint: null,
      };
    }
    this.healedStepsByRun.set(runKey, healedStepsInRun + 1);
    return outcome;
  }

  private async performAction({
    params,
    deadlineAt,
    touch,
    viewport,
  }: {
    params: ExecuteStepParams;
    deadlineAt: number;
    touch: boolean;
    viewport: { width: number; height: number };
  }): Promise<ActionResult> {
    const { session, action, actionTimeoutMs } = params;
    const { page } = session;
    const remaining = (): number => Math.max(1, deadlineAt - Date.now());
    const result: ActionResult = { errorText: null, clickPoint: null, navigationAttempted: false };
    try {
      switch (action.kind) {
        case "open": {
          result.navigationAttempted = true;
          const target = new URL(action.path, session.baseUrl);
          if (target.origin !== new URL(session.baseUrl).origin) {
            result.errorText = `navigation refused: ${redactUrl(target.toString())} is outside the run origin ${new URL(session.baseUrl).origin}`;
            break;
          }
          const response = await page.goto(target.toString(), { waitUntil: "load", timeout: remaining() });
          if (response === null) {
            result.errorText = "navigation produced no response";
          }
          break;
        }
        case "click": {
          if (action.target.by === "point") {
            result.clickPoint = await resolveClickPoint({ page, target: action.target, viewport, timeoutMs: remaining() });
            await pointerClick({ page, point: result.clickPoint, touch });
            break;
          }
          // Decision 6: a described (`clickOn`) target gets a short accessible-name budget, then the vision model.
          if (action.target.by === "described") {
            const locator = await waitForAccessibleTarget({ page, target: action.target, timeoutMs: Math.min(remaining(), DESCRIBED_TARGET_BUDGET_MS) });
            result.clickPoint = await resolveClickPoint({ page, target: action.target, viewport, timeoutMs: remaining() });
            if (touch) {
              await locator.tap({ timeout: remaining(), noWaitAfter: true });
            } else {
              await locator.click({ timeout: remaining(), noWaitAfter: true });
            }
            break;
          }
          const locator = await resolveUniqueTarget({ page, target: action.target, timeoutMs: remaining() });
          result.clickPoint = await locatorCenter({ locator, label: action.target.value, timeoutMs: remaining() });
          if (touch) {
            await locator.tap({ timeout: remaining(), noWaitAfter: true });
          } else {
            await locator.click({ timeout: remaining(), noWaitAfter: true });
          }
          break;
        }
        case "double-click": {
          result.clickPoint = await resolveClickPoint({ page, target: action.target, viewport, timeoutMs: remaining() });
          const startedMs = Date.now();
          await pointerDoubleClick({ page, point: result.clickPoint, touch });
          this.fireRepeatEvent({ session, kind: "double-click", count: 2, intervalMs: 0, targetDurationMs: 0, observedDurationMs: Date.now() - startedMs, errorSink: result });
          break;
        }
        case "repeat-click": {
          result.clickPoint = await resolveClickPoint({ page, target: action.target, viewport, timeoutMs: remaining() });
          // Clicks are issued at their declared offsets and never wait for the first one's request to finish.
          const startedMs = Date.now();
          let lastIssuedMs = startedMs;
          for (let index = 0; index < action.count; index += 1) {
            const wait = startedMs + index * action.intervalMs - Date.now();
            if (wait > 0) {
              await sleep(wait);
            }
            await pointerClick({ page, point: result.clickPoint, touch });
            lastIssuedMs = Date.now();
          }
          this.fireRepeatEvent({
            session,
            kind: "repeat-click",
            count: action.count,
            intervalMs: action.intervalMs,
            targetDurationMs: (action.count - 1) * action.intervalMs,
            observedDurationMs: lastIssuedMs - startedMs,
            errorSink: result,
          });
          break;
        }
        case "type": {
          const locator = action.target.by === "point" ? null
            : action.target.by === "described" ? locatorForTarget({ page, target: action.target })
            : await resolveUniqueTarget({ page, target: action.target, timeoutMs: remaining(), preferEditable: true });
          if (locator === null) {
            result.errorText = "type needs a selector or text target, not a point";
            break;
          }
          const typed = resolveAccountText({ repoPath: params.paths.repoPath, text: action.text });
          if (!typed.ok) {
            result.errorText = typed.reason;
            break;
          }
          await locator.fill(typed.text, { timeout: remaining() });
          break;
        }
        case "press":
          await pressKey({ page, key: action.key, input: session.profile.input });
          break;
        case "back": {
          result.navigationAttempted = true;
          if (!(await this.gateUserBehavior({ session, kind: "back-while-pending", deadlineAt, result }))) {
            break;
          }
          const response = await page.goBack({ waitUntil: "load", timeout: remaining() });
          if (response === null && session.page.url() === "about:blank") {
            result.errorText = "no earlier history entry";
          }
          break;
        }
        case "reload": {
          result.navigationAttempted = true;
          if (!(await this.gateUserBehavior({ session, kind: "refresh-while-pending", deadlineAt, result }))) {
            break;
          }
          await page.reload({ waitUntil: "load", timeout: remaining() });
          break;
        }
        case "snapshot":
        case "check":
          break;
        case "condition-trigger": {
          const reached = await awaitTrigger({ session, trigger: action.trigger, deadlineAt });
          if (!reached) {
            result.errorText = `declared trigger (${action.trigger.kind}) was not reached within ${actionTimeoutMs} ms`;
          }
          break;
        }
      }
    } catch (error) {
      result.errorText = describeError({ error, actionTimeoutMs: NAVIGATION_KINDS.has(action.kind) ? Math.max(actionTimeoutMs, NAVIGATION_FLOOR_MS) : actionTimeoutMs });
    }
    return result;
  }

  /**
   * refresh/back while pending: the profile declares a trigger; the reload/back waits for it (bounded), then runs
   * immediately. Returns false (and records why) when the trigger was not reached, so nothing is faked.
   */
  private async gateUserBehavior({
    session,
    kind,
    deadlineAt,
    result,
  }: {
    session: ExecutionSession;
    kind: "refresh-while-pending" | "back-while-pending";
    deadlineAt: number;
    result: ActionResult;
  }): Promise<boolean> {
    const user = session.profile.user;
    if (user.kind !== kind || session.userActionEventId === null) {
      return true;
    }
    const reached = await awaitTrigger({ session, trigger: user.trigger, deadlineAt });
    if (!reached) {
      result.errorText = `declared ${kind} trigger (${user.trigger.kind}) was not reached before the action deadline; the user behavior was not executed`;
      return false;
    }
    session.recorder.markFired(session.userActionEventId);
    return true;
  }

  /** A double-click / repeat-click that matches the frozen profile's user behavior fires its `user-action` event. */
  private fireRepeatEvent({
    session,
    kind,
    count,
    intervalMs,
    targetDurationMs,
    observedDurationMs,
    errorSink,
  }: {
    session: ExecutionSession;
    kind: "double-click" | "repeat-click";
    count: number;
    intervalMs: number;
    targetDurationMs: number;
    observedDurationMs: number;
    errorSink: ActionResult;
  }): void {
    const user = session.profile.user;
    if (user.kind !== "repeat-action" || session.userActionEventId === null || user.action !== kind) {
      return;
    }
    if (kind === "repeat-click" && (user.count !== count || user.intervalMs !== intervalMs)) {
      errorSink.errorText = `repeat-click ${count}x/${intervalMs} ms does not match the frozen profile (${user.count}x/${user.intervalMs} ms); the user behavior was not recorded as executed`;
      return;
    }
    session.recorder.markFired(session.userActionEventId, {
      measurements: [{ metric: "duration-ms", target: targetDurationMs, observed: observedDurationMs }],
    });
  }
}
