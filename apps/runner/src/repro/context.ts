import type { ConditionTrigger, Expectation, ReproObservation, ReproTarget, StepPurpose } from "@sentra/contracts";

/**
 * What a repro module sees. The module receives a `ReproContext` and nothing else: no page, context, browser
 * endpoint, base URL, process control or network. Every method is one instrumented step executed by the runner
 * (one `steps.jsonl` line, one screenshot, `inRepro: true`). The runtime lives in `harness-child.mjs`; these types
 * are the documented shape and are what the parent validates messages against.
 */

/** Element reference. `testId` is sugar for `[data-testid="<value>"]`. */
export type ReproTargetSpec =
  | { testId: string }
  | { selector: string }
  | { text: string }
  | { x: number; y: number };

export interface ReproStepBase {
  /** Plain-language label of the step; defaults to a generated one. */
  instruction?: string;
  /** Waited on (polled until the action deadline) after the action; the result reports `expectationMet`. */
  expect?: Expectation;
}

export interface ReproOpenInput extends ReproStepBase {
  /** Path on the app origin, e.g. "/flow-a". Absolute URLs are refused by the runner. */
  path: string;
}

export interface ReproClickInput extends ReproStepBase {
  target: ReproTargetSpec;
}

export interface ReproRepeatClickInput extends ReproStepBase {
  target: ReproTargetSpec;
  count: number;
  intervalMs: number;
}

export interface ReproTypeInput extends ReproStepBase {
  target: ReproTargetSpec;
  text: string;
}

export interface ReproPressInput extends ReproStepBase {
  key: string;
}

export interface ReproCheckInput {
  instruction: string;
  expect: Expectation;
}

export interface ReproTriggerInput extends ReproStepBase {
  trigger: ConditionTrigger;
}

export type ReproScreenshot = { status: "captured"; path: string } | { status: "failed"; reason: string } | { status: "skipped" };

/** Result of one step. Page-derived strings are untrusted data. */
export interface ReproStepResult {
  stepIndex: number;
  /** true when the action itself succeeded (`errorText === null`). An unmet expectation does not make this false. */
  ok: boolean;
  errorText: string | null;
  /** null when no expectation was given. */
  expectationMet: boolean | null;
  currentUrl: string | null;
  title: string;
  /** Bracketed accessibility snapshot of the page body, max 6000 characters. */
  snapshot: string;
  screenshot: ReproScreenshot;
  /** Console/page/request errors since the previous step; injected faults are marked `[injected]`. */
  errors: string[];
}

export interface ReproInfo {
  bugId: string;
  attemptId: string;
  targetInstance: ReproTarget;
  purpose: Extract<StepPurpose, "repro" | "verify">;
  engine: string;
  profileId: string;
  profileHash: string;
  /** The bug note's defect signature. The observation must carry exactly this string. */
  defectSignature: string;
}

export interface ReproConclusionInput {
  /** The behavior the app should show, in words. */
  expectedObservation: string;
  /** Values the module measured from step results (strings, numbers, booleans, null). */
  measuredActual: Record<string, string | number | boolean | null>;
  /** Did the measured values show the expected behavior? */
  expectation: { matched: boolean; detail: string };
  /** Did the measured values show the specific defect named in the bug note? */
  defect: { matched: boolean; detail: string };
}

export interface ReproUnsupportedInput {
  expectedObservation: string;
  reason: string;
}

export interface ReproExtractInput {
  /** Text to search, normally `result.snapshot`. */
  text: string;
  /** JavaScript regular expression source; the first capture group (or the whole match) is returned. */
  pattern: string;
}

export interface ReproContext {
  readonly info: ReproInfo;
  open(input: ReproOpenInput): Promise<ReproStepResult>;
  click(input: ReproClickInput): Promise<ReproStepResult>;
  doubleClick(input: ReproClickInput): Promise<ReproStepResult>;
  repeatClick(input: ReproRepeatClickInput): Promise<ReproStepResult>;
  type(input: ReproTypeInput): Promise<ReproStepResult>;
  press(input: ReproPressInput): Promise<ReproStepResult>;
  back(input?: ReproStepBase): Promise<ReproStepResult>;
  reload(input?: ReproStepBase): Promise<ReproStepResult>;
  snapshot(input?: ReproStepBase): Promise<ReproStepResult>;
  check(input: ReproCheckInput): Promise<ReproStepResult>;
  waitForTrigger(input: ReproTriggerInput): Promise<ReproStepResult>;
  /** Pause without a step, at most 10000 ms. */
  wait(input: { ms: number }): Promise<void>;
  /** Pure text helper: first capture group of `pattern` in `text`, or null. */
  extract(input: ReproExtractInput): string | null;
  /**
   * Builds the observation from the two checks. expectation only -> expected-behavior; defect only -> defect-present;
   * neither or both -> error (an ambiguous measurement is never bug evidence).
   */
  conclude(input: ReproConclusionInput): ReproObservation;
  /** The setup the repro needs cannot be arranged. Maps to Blocked, never to bug-present. */
  unsupported(input: ReproUnsupportedInput): ReproObservation;
}

/** Signature of the single module entry point. */
export type ReproEntry = (context: ReproContext) => Promise<ReproObservation>;

// ---------------------------------------------------------------------------
// Parent <-> child protocol (IPC). The child never sees anything but these messages.
// ---------------------------------------------------------------------------

export type ReproActionKind =
  | "open"
  | "click"
  | "double-click"
  | "repeat-click"
  | "type"
  | "press"
  | "back"
  | "reload"
  | "snapshot"
  | "check"
  | "condition-trigger";

export type ChildMessage =
  | { type: "action"; id: number; action: unknown }
  | { type: "complete"; observation: unknown }
  | { type: "module-error"; message: string };

export type ParentMessage =
  | { type: "start"; info: ReproInfo }
  | { type: "result"; id: number; result: ReproStepResult }
  | { type: "refused"; id: number; reason: string };

/** Exit codes of the child process. The parent maps them; the module cannot choose any of them. */
export const CHILD_EXIT = {
  expectedBehavior: 0,
  defectPresent: 1,
  unsupported: 20,
  observationError: 21,
  scriptError: 22,
  noCompletion: 23,
} as const;
