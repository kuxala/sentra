import { CUSTOMER_TYPE_LABELS, ExplainOutputSchema, SummarizeOutputSchema } from "@sentra/contracts";
import type { ExplainOutput, FindingRow, HandTestFile, PrProblem, SummarizeOutput } from "@sentra/contracts";
import type { ModelChatResult, ModelProvider } from "@sentra/model-provider";
import {
  buildExplainMessages,
  buildSummarizeMessages,
  renderTestSteps,
  type FailedExecution,
} from "./summarize-prompt";

export type { FailedExecution } from "./summarize-prompt";

/** The PR comment's problem fields, plus what the AI needs to explain one later. */
export interface SummaryResult {
  /** One entry per failed execution, in the order the failures were given. */
  problems: PrProblem[];
  usedAi: boolean;
  /** Why AI output is missing, null when AI answered or was not used. */
  aiNote: string | null;
}

export type ExplainProblemResult =
  | { kind: "explanation"; matched: PrProblem; explanation: string; reproSteps: string[] }
  | { kind: "ambiguous"; candidates: PrProblem[] }
  | { kind: "not-found" };

export interface SummarizeProblemsParams {
  failures: readonly FailedExecution[];
  /** Null means AI is not allowed for this run; every problem is a fallback and no call is made. */
  provider: ModelProvider | null;
}

export interface ExplainProblemParams {
  problemRef: string;
  problems: readonly PrProblem[];
  tests: readonly HandTestFile[];
  findings: readonly FindingRow[];
  provider: ModelProvider | null;
}

export interface FallbackProblemParams {
  failure: FailedExecution;
}

type SummarizedProblem = SummarizeOutput["problems"][number];

const MAX_TITLE_CHARS = 90;
const MAX_WHAT_HAPPENED_CHARS = 400;
const MAX_EXPECTED_CHARS = 300;
const MAX_EXPLANATION_CHARS = 1200;
const MAX_REPRO_STEPS = 15;
const SUMMARIZE_MAX_OUTPUT_TOKENS = 1500;
const EXPLAIN_MAX_OUTPUT_TOKENS = 1500;
const EMPTY_OBSERVED = "The check failed.";
const EMPTY_EXPECTED = "The check to pass.";
const NO_RECORDED_STEPS = "No test steps were recorded for this check; run it again to reproduce.";

/**
 * Deterministic problem for one failure. Always valid as `PrProblem`, with no model call:
 * the title names the customer type, what happened comes from the findings row and what was
 * expected comes from the test's last expectation.
 */
export function fallbackProblem({ failure }: FallbackProblemParams): PrProblem {
  const label = CUSTOMER_TYPE_LABELS[failure.profileId];
  const name = failure.test?.name ?? failure.executionKey;
  const observed = failure.observed.trim();
  const expected = lastExpectText({ test: failure.test }) ?? EMPTY_EXPECTED;
  return {
    scenarioKey: failure.executionKey,
    customerType: failure.profileId,
    title: cutText({ value: `${label} could not finish ${name}`, max: MAX_TITLE_CHARS }),
    whatHappened: cutText({
      value: observed.length === 0 ? EMPTY_OBSERVED : observed,
      max: MAX_WHAT_HAPPENED_CHARS,
    }),
    expected: cutText({ value: expected, max: MAX_EXPECTED_CHARS }),
  };
}

/**
 * One model call for the whole run, then a fallback for every execution key the model did not
 * answer. The model can never add a key that is not among the failures.
 */
export async function summarizeProblems({
  failures,
  provider,
}: SummarizeProblemsParams): Promise<SummaryResult> {
  if (failures.length === 0) {
    return { problems: [], usedAi: false, aiNote: null };
  }
  if (provider === null) {
    return { problems: fallbacks({ failures }), usedAi: false, aiNote: null };
  }

  const result = await provider.chat({
    purpose: "summarize",
    messages: buildSummarizeMessages({ failures }),
    maxOutputTokens: SUMMARIZE_MAX_OUTPUT_TOKENS,
    responseFormat: "json",
  });
  if (result.kind !== "ok") {
    return { problems: fallbacks({ failures }), usedAi: false, aiNote: failureNote({ result }) };
  }

  const output = parseSummarizeOutput({ content: result.response.content });
  if (output === null) {
    return { problems: fallbacks({ failures }), usedAi: false, aiNote: "AI answer was invalid" };
  }

  const failureKeys = new Set(failures.map((failure) => failure.executionKey));
  const byKey = new Map<string, SummarizedProblem>();
  for (const entry of output.problems) {
    if (failureKeys.has(entry.scenarioKey) && !byKey.has(entry.scenarioKey)) {
      byKey.set(entry.scenarioKey, entry);
    }
  }

  return {
    problems: failures.map((failure) => {
      const summarized = byKey.get(failure.executionKey);
      if (summarized === undefined) {
        return fallbackProblem({ failure });
      }
      return {
        scenarioKey: failure.executionKey,
        customerType: failure.profileId,
        title: summarized.title,
        whatHappened: summarized.whatHappened,
        expected: summarized.expected,
      };
    }),
    usedAi: true,
    aiNote: null,
  };
}

/**
 * Resolve `@sentra explain <problem>` against the problems of the last comment and explain the
 * match. One model call at most; the fallback uses the problem text and the test steps, so the
 * reply is useful when AI is off or fails.
 */
export async function explainProblem({
  problemRef,
  problems,
  tests,
  findings,
  provider,
}: ExplainProblemParams): Promise<ExplainProblemResult> {
  const match = matchProblem({ problemRef, problems });
  if (match.kind === "ambiguous") {
    return { kind: "ambiguous", candidates: match.candidates };
  }
  if (match.kind === "none") {
    return { kind: "not-found" };
  }
  const matched = match.problem;

  const test = findTest({ scenarioKey: matched.scenarioKey, tests });
  const finding = findings.find((row) => row.scenarioKey === matched.scenarioKey);
  const observed = finding !== undefined && finding.observed.trim().length > 0 ? finding.observed : matched.whatHappened;
  const testSteps = test === null ? [] : renderTestSteps({ steps: test.steps });
  const explanation = fallbackExplanation({ problem: matched });
  const reproSteps = fallbackReproSteps({ steps: testSteps });

  // Without test steps the model has no source for reproduction steps, so answer deterministically.
  if (provider === null || testSteps.length === 0) {
    return { kind: "explanation", matched, explanation, reproSteps };
  }

  const result = await provider.chat({
    purpose: "explain",
    messages: buildExplainMessages({ problem: matched, test, observed }),
    maxOutputTokens: EXPLAIN_MAX_OUTPUT_TOKENS,
    responseFormat: "json",
  });
  if (result.kind !== "ok") {
    return { kind: "explanation", matched, explanation, reproSteps };
  }

  const output = parseExplainOutput({ content: result.response.content });
  if (output === null) {
    return { kind: "explanation", matched, explanation, reproSteps };
  }
  return {
    kind: "explanation",
    matched,
    explanation: output.explanation,
    reproSteps: output.reproSteps,
  };
}

interface MatchProblemParams {
  problemRef: string;
  problems: readonly PrProblem[];
}

type MatchProblemResult =
  | { kind: "match"; problem: PrProblem }
  | { kind: "ambiguous"; candidates: PrProblem[] }
  | { kind: "none" };

interface CompactParams {
  value: string;
}

interface ResolvedParams {
  candidates: PrProblem[];
}

interface LogicalIdParams {
  scenarioKey: string;
}

/** Lowercase letters and digits only: case, dashes, spaces and punctuation do not matter. */
function compact({ value }: CompactParams): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** The execution key without its trailing profile segment (`FN-CPN-DB` is `FN-CPN`). */
function logicalIdOf({ scenarioKey }: LogicalIdParams): string {
  const dash = scenarioKey.lastIndexOf("-");
  return dash > 0 ? scenarioKey.slice(0, dash) : scenarioKey;
}

function resolved({ candidates }: ResolvedParams): MatchProblemResult | null {
  if (candidates.length === 0) {
    return null;
  }
  const [only] = candidates;
  return candidates.length === 1 && only !== undefined
    ? { kind: "match", problem: only }
    : { kind: "ambiguous", candidates };
}

/**
 * In order: the comment's list number, the full execution key, the logical scenario id without the
 * profile suffix, the displayed title, then a title substring. Everything but the number compares
 * case-, dash- and space-insensitively. Several hits at one step are ambiguous, never a guess.
 */
function matchProblem({ problemRef, problems }: MatchProblemParams): MatchProblemResult {
  const ref = problemRef.trim();
  const compactRef = compact({ value: ref });
  if (compactRef.length === 0) {
    return { kind: "none" };
  }

  if (/^[0-9]+$/.test(ref)) {
    const byNumber = problems[Number(ref) - 1];
    if (byNumber !== undefined) {
      return { kind: "match", problem: byNumber };
    }
  }

  const steps: PrProblem[][] = [
    problems.filter((problem) => compact({ value: problem.scenarioKey }) === compactRef),
    problems.filter((problem) => compact({ value: logicalIdOf({ scenarioKey: problem.scenarioKey }) }) === compactRef),
    problems.filter((problem) => compact({ value: problem.title }) === compactRef),
    problems.filter((problem) => compact({ value: problem.title }).includes(compactRef)),
  ];
  for (const candidates of steps) {
    const result = resolved({ candidates });
    if (result !== null) {
      return result;
    }
  }
  return { kind: "none" };
}

interface FindTestParams {
  scenarioKey: string;
  tests: readonly HandTestFile[];
}

function findTest({ scenarioKey, tests }: FindTestParams): HandTestFile | null {
  const exact = tests.find((test) => test.name === scenarioKey);
  if (exact !== undefined) {
    return exact;
  }
  const byPrefix = tests.filter((test) => scenarioKey.startsWith(`${test.name}-`));
  if (byPrefix.length === 0) {
    return null;
  }
  return byPrefix.reduce((longest, test) => (test.name.length > longest.name.length ? test : longest));
}

function lastExpectText({ test }: LastExpectTextParams): string | null {
  if (test === null) {
    return null;
  }
  for (let index = test.steps.length - 1; index >= 0; index -= 1) {
    const step = test.steps[index];
    if (step !== undefined && "expect" in step && step.expect !== undefined && step.expect.length > 0) {
      return step.expect;
    }
  }
  return null;
}

interface LastExpectTextParams {
  test: HandTestFile | null;
}

function fallbackExplanation({ problem }: FallbackExplanationParams): string {
  return cutText({
    value: `${problem.whatHappened} Expected: ${problem.expected}`,
    max: MAX_EXPLANATION_CHARS,
  });
}

interface FallbackExplanationParams {
  problem: PrProblem;
}

function fallbackReproSteps({ steps }: FallbackReproStepsParams): string[] {
  const bounded = steps.slice(0, MAX_REPRO_STEPS);
  return bounded.length === 0 ? [NO_RECORDED_STEPS] : bounded;
}

interface FallbackReproStepsParams {
  steps: readonly string[];
}

function fallbacks({ failures }: FallbacksParams): PrProblem[] {
  return failures.map((failure) => fallbackProblem({ failure }));
}

interface FallbacksParams {
  failures: readonly FailedExecution[];
}

function failureNote({ result }: FailureNoteParams): string {
  if (result.kind === "over-quota") {
    return "AI budget used up";
  }
  if (result.kind === "unavailable") {
    return `AI unavailable: ${result.reason}`;
  }
  return `AI unavailable: ${result.message}`;
}

interface FailureNoteParams {
  result: Exclude<ModelChatResult, { kind: "ok" }>;
}

function parseSummarizeOutput({ content }: ParseContentParams): SummarizeOutput | null {
  const parsed = parseJson({ content });
  if (parsed === undefined) {
    return null;
  }
  const output = SummarizeOutputSchema.safeParse(parsed);
  return output.success ? output.data : null;
}

function parseExplainOutput({ content }: ParseContentParams): ExplainOutput | null {
  const parsed = parseJson({ content });
  if (parsed === undefined) {
    return null;
  }
  const output = ExplainOutputSchema.safeParse(parsed);
  return output.success ? output.data : null;
}

function parseJson({ content }: ParseContentParams): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return undefined;
  }
}

interface ParseContentParams {
  content: string;
}

function cutText({ value, max }: CutTextParams): string {
  return value.length > max ? value.slice(0, max) : value;
}

interface CutTextParams {
  value: string;
  max: number;
}
