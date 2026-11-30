import type { Page } from "playwright";
import type { ActionTarget, Point, StepHealing, Viewport, VisionUnavailableReason } from "@sentra/contracts";
import { groundOnScreenshot, GROUNDING_TIMEOUT_POLICY, LOCAL_VISION_MANIFEST } from "@sentra/local-vision";
import type { GroundingBudget, GroundingRequest, GroundingResult } from "@sentra/local-vision";

/**
 * One vision healing attempt for a click whose target could not be resolved (index.md Decisions 6, 9 and 10).
 * One call = at most one viewport screenshot, one model request and one `healing` record.
 *
 * - The instruction is built only from the step's own target ("add-to-cart" -> "add to cart button",
 *   or the `clickText` / `clickOn` string as written). Page text never reaches the model.
 * - Screenshot bytes and the request body are never logged; the record carries only the short instruction.
 * - The model output is a point. It is accepted only when it lies inside the viewport and lands on (or
 *   inside) an interactive element; a point on empty background is not-found.
 * - This client adds no limiter: the runner issues one vision call at a time (Decision 9), so the
 *   shared `llama-server` never sees two requests from us at once (see `ground.ts`).
 */

/** Decision 9 budgets and cap. */
export interface HealingBudgets {
  /** First call of the process: `llama-server` loads the model on demand. */
  coldMs: number;
  /** Once the server answered at least once in this process. */
  warmMs: number;
  /** At most this many healed steps per run; afterwards healing is `skipped`. */
  maxHealedStepsPerRun: number;
}

export const HEALING_BUDGETS: HealingBudgets = {
  coldMs: GROUNDING_TIMEOUT_POLICY.coldMs,
  warmMs: GROUNDING_TIMEOUT_POLICY.warmMs,
  maxHealedStepsPerRun: 20,
};

/** The model release recorded in the step log; the local-vision manifest is the single source. */
export const HEALING_MODEL_LABEL = LOCAL_VISION_MANIFEST.modelLabel;

const SCREENSHOT_TIMEOUT_MS = 10_000;
const MAX_REASON_CHARS = 200;

/** Elements a healed point may land on or inside. Anything else is background, not a target. */
const INTERACTIVE_SELECTOR = "button, a, input, select, textarea, label, summary, [role=button], [role=link], [role=menuitem], [tabindex]:not([tabindex=\"-1\"]), [onclick], [data-testid]";

/** The page operations healing needs; `runnerHealingPage` implements them on a Playwright page. */
export interface HealingPage {
  /** Viewport PNG at device scale 1. */
  captureScreenshot(): Promise<Uint8Array>;
  /** True when the point lands on, or inside, an interactive element. */
  hitsInteractiveElement(params: { point: Point }): Promise<boolean>;
}

interface ElementAtPointArg {
  x: number;
  y: number;
  selector: string;
}

/** The Playwright-backed `HealingPage`: one viewport screenshot at CSS scale, one element-from-point probe. */
export function runnerHealingPage({ page }: { page: Page }): HealingPage {
  return {
    captureScreenshot: (): Promise<Uint8Array> => page.screenshot({ type: "png", scale: "css", timeout: SCREENSHOT_TIMEOUT_MS }),
    hitsInteractiveElement: async ({ point }: { point: Point }): Promise<boolean> => {
      try {
        return await page.evaluate(
          ({ x, y, selector }: ElementAtPointArg): boolean => {
            const element = document.elementFromPoint(x, y);
            if (element === null || element === document.documentElement || element === document.body) {
              return false;
            }
            if (element.closest(selector) !== null) {
              return true;
            }
            for (let node: Element | null = element, depth = 0; node !== null && node !== document.body && depth < 6; node = node.parentElement, depth += 1) {
              if (getComputedStyle(node).cursor === "pointer") {
                return true;
              }
            }
            return false;
          },
          { x: point.x, y: point.y, selector: INTERACTIVE_SELECTOR },
        );
      } catch {
        return false;
      }
    },
  };
}

/** The run's vision server: a loopback URL plus why it is missing when it is null (P2 contracts). */
export interface VisionAvailability {
  url: string | null;
  unavailableReason: VisionUnavailableReason | null;
}

/** Injected in tests; production uses `groundOnScreenshot` from `@sentra/local-vision`. */
export type GroundingFunction = (request: GroundingRequest) => Promise<GroundingResult>;

export interface VisionHealParams {
  page: HealingPage;
  /** The step's own target; the instruction is derived from it and nothing else. */
  target: Exclude<ActionTarget, { by: "point" }>;
  trigger: StepHealing["trigger"];
  vision: VisionAvailability;
  viewport: Viewport;
  /** Healed steps already recorded in this run (Decision 9 cap). */
  healedStepsInRun: number;
  ground?: GroundingFunction;
  budgets?: Partial<HealingBudgets>;
}

export interface VisionHealing {
  healing: StepHealing;
  /** Point to click, only when the outcome is `healed`; the caller clicks it through the pointer path. */
  clickPoint: Point | null;
}

/** True once the server answered in this process; the next call may use the warm budget. */
let serverAnswered = false;

interface HealingRecordParams {
  trigger: StepHealing["trigger"];
  originalTarget: string;
  outcome: StepHealing["outcome"];
  instruction: string;
  clickPoint?: Point | null;
  modelLabel?: string;
  durationMs?: number;
  note?: string | null;
}

/** The record shape `StepHealingSchema` validates; empty instruction means the model was never asked. */
function healingRecord({
  trigger,
  originalTarget,
  outcome,
  instruction,
  clickPoint = null,
  modelLabel = HEALING_MODEL_LABEL,
  durationMs = 0,
  note = null,
}: HealingRecordParams): StepHealing {
  return { outcome, trigger, originalTarget, instruction, clickPoint, modelLabel, durationMs, note };
}

function notHealed(params: HealingRecordParams): VisionHealing {
  return { healing: healingRecord(params), clickPoint: null };
}

/** One short line, bounded: Playwright and HTTP messages carry newlines and long detail. */
function shortReason({ error }: { error: unknown }): string {
  const text = error instanceof Error ? (error.message.split("\n")[0] ?? error.name) : String(error);
  return text.length > MAX_REASON_CHARS ? `${text.slice(0, MAX_REASON_CHARS)}...` : text;
}

const TESTID_SELECTOR = /^\[data-testid="((?:[^"\\]|\\.)*)"\]$/;

function testIdOf({ selector }: { selector: string }): string | null {
  const match = TESTID_SELECTOR.exec(selector);
  const testId = match?.[1];
  return testId === undefined ? null : testId.replace(/\\(["\\])/g, "$1");
}

/** `add-to-cart` -> `add to cart button`: the words a person would say, not the attribute value. */
function humanizeTestId({ testId }: { testId: string }): string {
  const words = testId
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());
  return words.length === 0 ? testId : `${words.join(" ")} button`;
}

/** The testid, text or description the step asked for; the CSS wrapper is never the original target. */
function originalTargetOf({ target }: { target: Exclude<ActionTarget, { by: "point" }> }): string {
  if (target.by !== "selector") {
    return target.value;
  }
  return testIdOf({ selector: target.value }) ?? target.value;
}

/** Decision 6: the model is told the step's own target, humanized when it is a testid, and nothing from the page. */
function instructionFor({ target }: { target: Exclude<ActionTarget, { by: "point" }> }): string {
  if (target.by !== "selector") {
    return target.value;
  }
  const testId = testIdOf({ selector: target.value });
  return testId === null ? target.value : humanizeTestId({ testId });
}

function insideViewport({ point, viewport }: { point: Point; viewport: Viewport }): boolean {
  return (
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    point.x >= 0 &&
    point.y >= 0 &&
    point.x < viewport.width &&
    point.y < viewport.height
  );
}

/** Why the run has no vision server, as a short honest line. A missing reason is treated as not-installed. */
function unavailableNote({ reason }: { reason: VisionUnavailableReason | null }): { outcome: StepHealing["outcome"]; note: string } {
  switch (reason) {
    case "off":
      return { outcome: "skipped", note: "AI is off for this run (--no-ai or ai.localModel: off)" };
    case "not-installed":
      return { outcome: "unavailable", note: "the local vision model is not installed; run `sentra-runner model import --path <dir>`" };
    case "unsupported-platform":
      return { outcome: "unavailable", note: "the local vision model is unsupported on this platform" };
    case "server-failed":
      return { outcome: "unavailable", note: "the local vision server did not start" };
    case null:
      return { outcome: "unavailable", note: "no vision server URL and no reason was recorded (treated as not-installed)" };
  }
}

/**
 * Takes one screenshot, asks the model once, and returns the decision plus a click point on success.
 * Resolves for every expected failure; a model problem never throws and never crashes a run.
 */
export async function healClick({
  page,
  target,
  trigger,
  vision,
  viewport,
  healedStepsInRun,
  ground = groundOnScreenshot,
  budgets = {},
}: VisionHealParams): Promise<VisionHealing> {
  const limits: HealingBudgets = { ...HEALING_BUDGETS, ...budgets };
  const originalTarget = originalTargetOf({ target });
  const instruction = instructionFor({ target });

  if (healedStepsInRun >= limits.maxHealedStepsPerRun) {
    return notHealed({
      trigger,
      originalTarget,
      outcome: "skipped",
      instruction: "",
      note: `healing cap of ${limits.maxHealedStepsPerRun} steps per run reached`,
    });
  }

  if (vision.url === null) {
    const { outcome, note } = unavailableNote({ reason: vision.unavailableReason });
    return notHealed({ trigger, originalTarget, outcome, instruction: "", note });
  }

  let screenshot: Uint8Array;
  try {
    screenshot = await page.captureScreenshot();
  } catch (error) {
    return notHealed({ trigger, originalTarget, outcome: "unavailable", instruction: "", note: `screenshot failed: ${shortReason({ error })}` });
  }

  const budget: GroundingBudget = serverAnswered ? "warm" : "cold";
  let result: GroundingResult;
  try {
    result = await ground({ screenshot, viewport, instruction, baseUrl: vision.url, modelLabel: HEALING_MODEL_LABEL, budget });
  } catch (error) {
    return notHealed({ trigger, originalTarget, outcome: "unavailable", instruction, note: `grounding call failed: ${shortReason({ error })}` });
  }

  if (result.kind === "found" || result.kind === "not-found") {
    serverAnswered = true;
  }

  if (result.kind === "unavailable") {
    return notHealed({ trigger, originalTarget, outcome: "unavailable", instruction, modelLabel: result.modelLabel, durationMs: result.durationMs, note: result.reason });
  }
  if (result.kind === "error") {
    // The schema has no "error" outcome; the note keeps the caller's mistake visible instead of hiding it.
    return notHealed({ trigger, originalTarget, outcome: "unavailable", instruction, modelLabel: result.modelLabel, durationMs: result.durationMs, note: `grounding error: ${result.message}` });
  }
  if (result.kind === "not-found") {
    return notHealed({ trigger, originalTarget, outcome: "not-found", instruction, modelLabel: result.modelLabel, durationMs: result.durationMs, note: result.reason });
  }

  const point: Point = { x: Math.round(result.point.x), y: Math.round(result.point.y) };
  if (!insideViewport({ point, viewport })) {
    return notHealed({
      trigger,
      originalTarget,
      outcome: "not-found",
      instruction,
      modelLabel: result.modelLabel,
      durationMs: result.durationMs,
      note: `point ${point.x},${point.y} is outside the ${viewport.width}x${viewport.height} viewport`,
    });
  }
  if (!(await page.hitsInteractiveElement({ point }))) {
    return notHealed({
      trigger,
      originalTarget,
      outcome: "not-found",
      instruction,
      modelLabel: result.modelLabel,
      durationMs: result.durationMs,
      note: `no interactive element at ${point.x},${point.y}`,
    });
  }
  return {
    healing: healingRecord({
      trigger,
      originalTarget,
      outcome: "healed",
      instruction,
      clickPoint: point,
      modelLabel: result.modelLabel,
      durationMs: result.durationMs,
    }),
    clickPoint: point,
  };
}
