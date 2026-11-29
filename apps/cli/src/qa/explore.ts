import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExploreOutputSchema, RouteMapSchema, RunnerRequestSchema } from "@sentra/contracts";
import type {
  ActiveRunPhase,
  BrowserProfile,
  BuiltInProfileId,
  ExploreOutput,
  HandStep,
  HandTestFile,
  RouteMap,
  RunnerCommand,
  RunnerRequest,
} from "@sentra/contracts";
import type { ModelChatResult, ModelProvider } from "@sentra/model-provider";
import { getBuiltInProfile, isOkResponseFor, postCommand } from "@sentra/runner/public";
import type { OkResponse } from "@sentra/runner/public";
import { EXPLORE_SNAPSHOT_CHARS_PER_PAGE, buildExploreMessages } from "./explore-prompt";
import type { ExplorePage } from "./explore-prompt";

/**
 * Deterministic exploration before a test run: map the routes and take an accessibility snapshot
 * of each page through the runner, then one model call writes extra `HandTestFile` checks.
 *
 * The model is untrusted. A check is kept only when its name is well formed and every step is
 * grounded in what the runner actually saw: open paths among the explored paths, clickText values
 * in the snapshot of the last opened page, expect values in any explored snapshot. Steps other
 * than open, clickText, press and expect are dropped, so model output can never invent a URL or a
 * step kind. Page text and model output never reach the console: only counts are printed.
 */

/** Mirrors the default of `apps/runner/src/composite/test-command.ts`, so the exploration records the same app command. */
const DEFAULT_START_COMMAND = "node server.mjs --port {port}";
const BASELINE_PROFILE_ID = "desktop-baseline";
const MAX_EXPLORED_PAGES = 10;
const EXPLORE_MAX_OUTPUT_TOKENS = 3_000;
const AI_TESTS_DIR = join(".sentra", "cloud", "ai-tests");
const NAME_PATTERN = /^FN-AI-[A-Z0-9]{1,20}$/;
/** Report-only phases after mapping; `run end` finished needs evidence for every planned phase. */
const CLOSING_PHASES: readonly ActiveRunPhase[] = ["testing", "triage", "reproducing", "reporting"];

export interface ExploreAppParams {
  runnerPort: number;
  appUrl: string;
  repoPath: string;
  runName: string;
  provider: ModelProvider;
  maxTests: number;
  profiles: readonly BuiltInProfileId[];
}

export interface ExploreUsage {
  inputTokens: number;
  outputTokens: number;
}

/** One authored check that the grounding filter refused, with a reason but no page text. */
export interface ExploreDroppedTest {
  name: string;
  reason: string;
}

export interface ExploreDropped {
  count: number;
  reasons: ExploreDroppedTest[];
}

export interface ExploreAuthoredResult {
  kind: "authored";
  tests: HandTestFile[];
  dropped: ExploreDropped;
  usage: ExploreUsage;
}

export interface ExploreSkippedResult {
  kind: "skipped";
  reason: string;
}

export interface ExploreFailedResult {
  kind: "failed";
  reason: string;
}

export type ExploreResult = ExploreAuthoredResult | ExploreSkippedResult | ExploreFailedResult;

interface ExploreRunParams {
  runnerPort: number;
  appUrl: string;
  repoPath: string;
  provider: ModelProvider;
  maxTests: number;
  profiles: readonly BuiltInProfileId[];
  runId: string;
  runFolder: string;
}

interface ExplorePagesParams {
  runnerPort: number;
  runId: string;
  appUrl: string;
  routeMap: RouteMap;
}

interface ExplorePageParams {
  runnerPort: number;
  runId: string;
  attemptId: string;
  path: string;
  profile: BrowserProfile;
}

interface ExploredPathsParams {
  routeMap: RouteMap;
  appUrl: string;
}

interface SameOriginPathParams {
  url: string;
  origin: string;
}

interface FilterTestsParams {
  tests: readonly HandTestFile[];
  pages: readonly ExplorePage[];
  profiles: readonly BuiltInProfileId[];
  maxTests: number;
}

interface FilterTestsResult {
  kept: HandTestFile[];
  dropped: ExploreDroppedTest[];
}

interface GroundingParams {
  steps: readonly HandStep[];
  pageByPath: ReadonlyMap<string, ExplorePage>;
  pages: readonly ExplorePage[];
}

interface ExpectGroundedParams {
  text: string;
  pages: readonly ExplorePage[];
}

interface WriteAuthoredTestsParams {
  repoPath: string;
  tests: readonly HandTestFile[];
}

interface EndExploreRunParams {
  runnerPort: number;
  runId: string;
  failure: string | null;
}

interface ParseExploreOutputParams {
  content: string;
}

interface SkipReasonParams {
  result: Exclude<ModelChatResult, { kind: "ok" }>;
}

interface ReasonOfErrorParams {
  error: unknown;
}

interface CallParams<Command extends RunnerCommand> {
  runnerPort: number;
  command: Command;
  fields: Omit<Extract<RunnerRequest, { command: Command }>, "command">;
}

interface ExploreCommandErrorParams {
  command: RunnerCommand;
  code: string;
  message: string;
}

/** A runner command answered `ok: false`, or answered as another command. */
class ExploreCommandError extends Error {
  constructor({ command, code, message }: ExploreCommandErrorParams) {
    super(`${command}: ${code}: ${message}`);
    this.name = "ExploreCommandError";
  }
}

/**
 * Explores the running app and returns the authored checks. The exploration run is always ended in
 * a finally block: `finished` when the exploration completed (authored or skipped), `failed` with
 * the reason otherwise.
 */
export async function exploreApp({
  runnerPort,
  appUrl,
  repoPath,
  runName,
  provider,
  maxTests,
  profiles,
}: ExploreAppParams): Promise<ExploreResult> {
  let runId: string | null = null;
  let failure: string | null = null;
  try {
    const init = await call({
      runnerPort,
      command: "run init",
      fields: {
        name: `${runName}-explore`,
        appUrl,
        repoPath,
        startCommand: DEFAULT_START_COMMAND,
        scope: { kind: "all" },
        mode: "report-only",
        agents: ["functional"],
        engines: ["chromium"],
        requestedBrowserSlots: 1,
        fixture: { declared: false },
      },
    });
    runId = init.record.config.runId;
    return await exploreRun({
      runnerPort,
      appUrl,
      repoPath,
      provider,
      maxTests,
      profiles,
      runId,
      runFolder: init.runFolder,
    });
  } catch (error) {
    failure = reasonOfError({ error });
    return { kind: "failed", reason: failure };
  } finally {
    if (runId !== null) {
      await endExploreRun({ runnerPort, runId, failure });
    }
  }
}

async function exploreRun({
  runnerPort,
  appUrl,
  repoPath,
  provider,
  maxTests,
  profiles,
  runId,
  runFolder,
}: ExploreRunParams): Promise<ExploreResult> {
  await call({ runnerPort, command: "run phase", fields: { runId, phase: "mapping" } });
  await call({ runnerPort, command: "map", fields: { runId } });
  const routeMap = RouteMapSchema.parse(
    JSON.parse(readFileSync(join(runFolder, "routes.json"), "utf8")) as unknown,
  );
  const pages = await explorePages({ runnerPort, runId, appUrl, routeMap });
  if (pages.length === 0) {
    return { kind: "skipped", reason: "no pages could be explored" };
  }

  const result = await provider.chat({
    purpose: "explore",
    messages: buildExploreMessages({ pages, maxTests, profiles }),
    maxOutputTokens: EXPLORE_MAX_OUTPUT_TOKENS,
    responseFormat: "json",
  });
  if (result.kind !== "ok") {
    return { kind: "skipped", reason: skipReason({ result }) };
  }

  const output = parseExploreOutput({ content: result.response.content });
  if (output === null) {
    return { kind: "skipped", reason: "the AI returned invalid tests" };
  }

  const { kept, dropped } = filterTests({ tests: output.tests, pages, profiles, maxTests });
  writeAuthoredTests({ repoPath, tests: kept });
  console.log(`AI exploration: ${kept.length} checks written (${dropped.length} dropped)`);
  return {
    kind: "authored",
    tests: kept,
    dropped: { count: dropped.length, reasons: dropped },
    usage: { inputTokens: result.response.inputTokens, outputTokens: result.response.outputTokens },
  };
}

async function explorePages({ runnerPort, runId, appUrl, routeMap }: ExplorePagesParams): Promise<ExplorePage[]> {
  const paths = exploredPaths({ routeMap, appUrl });
  const profile = getBuiltInProfile(BASELINE_PROFILE_ID);
  if (profile === undefined) {
    throw new Error(`the ${BASELINE_PROFILE_ID} browser profile is not available`);
  }
  const pages: ExplorePage[] = [];
  for (const [index, path] of paths.entries()) {
    const page = await explorePage({ runnerPort, runId, attemptId: `explore-${index + 1}`, path, profile });
    if (page !== null) {
      pages.push(page);
    }
  }
  return pages;
}

/** Up to ten routes with a concrete URL: the first URL of each, same-origin paths only. */
function exploredPaths({ routeMap, appUrl }: ExploredPathsParams): string[] {
  const origin = new URL(appUrl).origin;
  const paths: string[] = [];
  for (const route of routeMap.routes) {
    if (paths.length >= MAX_EXPLORED_PAGES) {
      break;
    }
    const concreteUrl = route.concreteUrls[0];
    if (concreteUrl === undefined) {
      continue;
    }
    const path = sameOriginPath({ url: concreteUrl, origin });
    if (path !== null) {
      paths.push(path);
    }
  }
  return paths;
}

function sameOriginPath({ url, origin }: SameOriginPathParams): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== origin) {
      return null;
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

/** One page: open it, snapshot it, close the session. A page command that answers `ok: false` skips the page. */
async function explorePage({
  runnerPort,
  runId,
  attemptId,
  path,
  profile,
}: ExplorePageParams): Promise<ExplorePage | null> {
  let sessionId: string | null = null;
  try {
    const session = await call({
      runnerPort,
      command: "session open",
      fields: { runId, attemptId, executionKey: null, targetInstance: "dev", profile },
    });
    sessionId = session.sessionId;
    const opened = await call({
      runnerPort,
      command: "step",
      fields: {
        runId,
        sessionId,
        attemptId,
        purpose: "map",
        scenarioKey: null,
        targetInstance: "dev",
        action: { kind: "open", path, instruction: `Open ${path} for exploration` },
        modelLabel: null,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
      },
    });
    if (!opened.entry.navigationSucceeded || opened.entry.errorText !== null) {
      return null;
    }
    const snapshot = await call({
      runnerPort,
      command: "step",
      fields: {
        runId,
        sessionId,
        attemptId,
        purpose: "map",
        scenarioKey: null,
        targetInstance: "dev",
        action: { kind: "snapshot", instruction: `Snapshot ${path} for exploration` },
        modelLabel: null,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
      },
    });
    return {
      path,
      title: snapshot.title,
      snapshot: snapshot.snapshot.slice(0, EXPLORE_SNAPSHOT_CHARS_PER_PAGE),
    };
  } catch (error) {
    if (error instanceof ExploreCommandError) {
      return null;
    }
    throw error;
  } finally {
    if (sessionId !== null) {
      try {
        await call({ runnerPort, command: "session close", fields: { runId, sessionId } });
      } catch {
        // Closing is best effort; `run end` abandons any session the daemon still knows.
      }
    }
  }
}

/**
 * Keeps only grounded checks, at most `maxTests`. A check is dropped when its name is malformed or
 * duplicates a kept name, when it contains a step kind other than open/clickText/press/expect,
 * when an open path was not explored, when a clickText value is not in the last opened snapshot,
 * or when an expect value is not in any explored snapshot.
 */
function filterTests({ tests, pages, profiles, maxTests }: FilterTestsParams): FilterTestsResult {
  const pageByPath = new Map(pages.map((page) => [page.path, page]));
  const kept: HandTestFile[] = [];
  const dropped: ExploreDroppedTest[] = [];
  const keptNames = new Set<string>();
  for (const test of tests) {
    if (!NAME_PATTERN.test(test.name)) {
      dropped.push({ name: test.name, reason: "name does not match FN-AI-<LETTERS>" });
      continue;
    }
    if (keptNames.has(test.name)) {
      dropped.push({ name: test.name, reason: "duplicate name" });
      continue;
    }
    const problem = groundingProblem({ steps: test.steps, pageByPath, pages });
    if (problem !== null) {
      dropped.push({ name: test.name, reason: problem });
      continue;
    }
    if (kept.length >= maxTests) {
      dropped.push({ name: test.name, reason: "over the test limit" });
      continue;
    }
    kept.push({ ...test, profiles: [...profiles] });
    keptNames.add(test.name);
  }
  return { kept, dropped };
}

function groundingProblem({ steps, pageByPath, pages }: GroundingParams): string | null {
  let current: ExplorePage | null = null;
  for (const step of steps) {
    if ("open" in step) {
      const opened = pageByPath.get(step.open);
      if (opened === undefined) {
        return "open path is not among the explored paths";
      }
      current = opened;
      continue;
    }
    if ("clickText" in step) {
      if (current === null || !current.snapshot.includes(step.clickText)) {
        return "clickText is not in the last opened snapshot";
      }
      if (step.expect !== undefined && !expectGrounded({ text: step.expect, pages })) {
        return "expect text is not in any explored snapshot";
      }
      continue;
    }
    if ("press" in step) {
      if (step.expect !== undefined && !expectGrounded({ text: step.expect, pages })) {
        return "expect text is not in any explored snapshot";
      }
      continue;
    }
    if ("clickOn" in step) {
      if (step.expect !== undefined && !expectGrounded({ text: step.expect, pages })) {
        return "expect text is not in any explored snapshot";
      }
      continue;
    }
    if ("click" in step || "type" in step) {
      return "step kind is not allowed";
    }
    if ("expect" in step) {
      if (!expectGrounded({ text: step.expect, pages })) {
        return "expect text is not in any explored snapshot";
      }
      continue;
    }
    return "step kind is not allowed";
  }
  return null;
}

function expectGrounded({ text, pages }: ExpectGroundedParams): boolean {
  return pages.some((page) => page.snapshot.includes(text));
}

function parseExploreOutput({ content }: ParseExploreOutputParams): ExploreOutput | null {
  let raw: unknown;
  try {
    raw = JSON.parse(content) as unknown;
  } catch {
    return null;
  }
  const parsed = ExploreOutputSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function writeAuthoredTests({ repoPath, tests }: WriteAuthoredTestsParams): void {
  if (tests.length === 0) {
    return;
  }
  const directory = join(repoPath, AI_TESTS_DIR);
  mkdirSync(directory, { recursive: true });
  for (const test of tests) {
    writeFileSync(join(directory, `${test.name}.json`), `${JSON.stringify(test, null, 2)}\n`, "utf8");
  }
}

function skipReason({ result }: SkipReasonParams): string {
  if (result.kind === "over-quota") {
    return "AI budget used up";
  }
  if (result.kind === "unavailable") {
    return result.reason;
  }
  return result.message;
}

/**
 * Ends the exploration run: advance the remaining report-only phases so `finished` is allowed,
 * else end as `failed` with the reason. Never throws, so the exploration result survives.
 */
async function endExploreRun({ runnerPort, runId, failure }: EndExploreRunParams): Promise<void> {
  let reason = failure;
  if (reason === null) {
    try {
      for (const phase of CLOSING_PHASES) {
        await call({ runnerPort, command: "run phase", fields: { runId, phase } });
      }
      await call({ runnerPort, command: "run end", fields: { runId, state: "finished" } });
      return;
    } catch (error) {
      reason = reasonOfError({ error });
    }
  }
  try {
    await call({
      runnerPort,
      command: "run end",
      fields: { runId, state: "failed", reason: reason ?? "AI exploration failed" },
    });
  } catch {
    // Best effort: the caller still reports the exploration result.
  }
}

/** One daemon request; `ok: false` becomes an ExploreCommandError carrying the runner's code and message. */
async function call<Command extends RunnerCommand>({
  runnerPort,
  command,
  fields,
}: CallParams<Command>): Promise<OkResponse<Command>["result"]> {
  const request = RunnerRequestSchema.parse({ ...fields, command });
  const response = await postCommand({ port: runnerPort, request });
  if (!isOkResponseFor(response, command)) {
    if (response.ok) {
      throw new ExploreCommandError({ command, code: "unexpected-reply", message: `answered as ${response.command}` });
    }
    throw new ExploreCommandError({ command, code: response.error.code, message: response.error.message });
  }
  // The guard proves the ok reply belongs to `command`; TS cannot index the union by a generic key.
  return response.result as OkResponse<Command>["result"];
}

function reasonOfError({ error }: ReasonOfErrorParams): string {
  return error instanceof Error ? error.message : String(error);
}
