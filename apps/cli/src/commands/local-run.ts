import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseFindingsMarkdown } from "@sentra/api/public";
import {
  BOT_PROTECTION_MESSAGE,
  BuiltInProfileIdSchema,
  CUSTOMER_TYPE_LABELS,
  CliConfigSchema,
  HandTestFileSchema,
  ScenarioPlanSchema,
  TargetUrlSchema,
  formatLiveSiteLabel,
  targetModeForUrl,
} from "@sentra/contracts";
import type { CliConfig, FindingRow, HandTestFile, TargetMode } from "@sentra/contracts";
import { IS_WINDOWS, fileOpenerCommand, findFreePort, getBuiltInProfile, substitutePort } from "@sentra/runner/public";
import { runHandTests } from "@sentra/runner/test-command";
import { startApp } from "../app/start-app";
import type { StartedApp } from "../app/start-app";
import { ensureBrowser } from "../browser/ensure-browser";
import { detectApp } from "../detect/detect-app";
import { startLocalStack } from "../serve/local-stack";
import type { LocalStack } from "../serve/local-stack";
import type { StartLocalRunParams } from "../serve/local-run.controller";
import { ensureVision, healingHintLine, readHealingGaps } from "../vision/ensure-vision";
import { checkFirstLoad, isInteractiveTerminal, resolveOwnership } from "./live-site";

/**
 * The one-command local run: no cloud and no model. It loads `sentra.config.json`, detects and starts
 * the app, picks a browser, runs the repository's hand-written tests as the configured customer types,
 * serves the live dashboard, prints the results and keeps the dashboard up until Ctrl-C.
 *
 * Config, test loading and the result summary are exported so `ci` (P23) reuses the same behavior.
 */

const CONFIG_FILE = "sentra.config.json";
const DASHBOARD_FOLDER = "dashboard";
const BASIC_TEST_NAME = "FN-HOME";
const RUN_NAME_PREFIX = "local-";
const REQUESTED_SLOTS = 4;
/** A live site is shared: never open more than two browser sessions against it. */
const PUBLIC_SLOTS = 2;
const MAX_OBSERVED_CHARS = 120;
/** Recorded by `run init` when the app already runs: report-only runs never execute it. */
const PLACEHOLDER_START_COMMAND = "echo {port}";
const REPORT_NOT_BUILT = "Report: not built (Python 3 missing); results are in the run folder above";
const KEEP_OPEN_MESSAGE = "Dashboard stays open. Press Ctrl-C to stop.";
const NEEDS_GIT_MESSAGE = "Sentra needs a git repository. Run git init first.";
const INVALID_URL_MESSAGE = "Target URL must be an absolute HTTP(S) URL without embedded credentials:";
const DECLINED_MESSAGE = "Not testing: this site's ownership was not confirmed.";
const ALLOW_WRITES_WARNING = "Warning: --allow-writes is on; this run may change data on a live site.";
const ROOT_ISSUE_PATH = "(root)";
/** A home-page check with no profile left to compile still runs, as the plain desktop customer. */
const DEFAULT_HOME_PROFILES: CliConfig["profiles"] = ["desktop-baseline"];
/** Same list as `scripts/start.mjs`: the app's own console receives Ctrl-C on Windows too. */
const WINDOWS_CTRL_C_GRACE_MS = 300;
const FINDINGS_FOLDERS = ["FN", "CH"] as const;

export interface LocalRunArgs {
  /** Already-running app URL from `--url`; null means detect and start the app. */
  url: string | null;
  once: boolean;
  headed: boolean;
  /** Open the dashboard in the default browser when one is served. Defaults to true. */
  open?: boolean;
  recalibrate: boolean;
  /** `--no-ai`: never download or start the vision model; equals `ai.localModel: "off"`. */
  noAi?: boolean;
  /** `--yes`: the user already confirmed ownership of a non-interactive live site. */
  yes: boolean;
  /** `--allow-writes`: leave the read-only guard on the live site's origin. */
  allowWrites: boolean;
}

export interface RunLocalParams {
  /** Folder the command was started in; used to find the git repository root. */
  cwd: string;
  args: LocalRunArgs;
  /** Folder holding the built `dashboard/` bundle. */
  assetsDir: string;
}

export type ReadCliConfigResult =
  | { kind: "ok"; config: CliConfig }
  | { kind: "failed"; message: string };

export interface LoadRepoTestsParams {
  repoPath: string;
  /** Repository-relative folder from `config.testsDir`. */
  testsDir: string;
  /** Enabled customer types; tests keep only these profiles. */
  profiles: CliConfig["profiles"];
}

export type LoadRepoTestsResult =
  | { kind: "ok"; tests: HandTestFile[]; skippedTestNames: string[] }
  | { kind: "failed"; message: string };

export interface RunFailure {
  executionKey: string;
  /** Plain customer type of the execution's profile; null when the key is not in the plan. */
  customerTypeLabel: string | null;
  observed: string;
}

export interface RunResults {
  /** Distinct profile ids across the plan's executions. */
  customerTypeCount: number;
  /** Planned executions. */
  checkCount: number;
  failures: RunFailure[];
}

export type ReadRunResultsResult =
  | { kind: "ok"; results: RunResults }
  | { kind: "failed"; message: string };

interface BuildBasicHomeTestParams {
  profiles: CliConfig["profiles"];
  readyPath: string;
}

export interface RunScopeParams {
  /** Git repository root from `findRepoRoot`; null when `cwd` is not inside a repository. */
  gitRoot: string | null;
  /** Folder the command was started in. */
  cwd: string;
  targetMode: TargetMode;
}

export type RunScope = { kind: "ok"; repoPath: string } | { kind: "needs-git" };

interface CustomerTypeLabelParams {
  profileId: string;
}

interface ReadFindingsParams {
  runFolder: string;
}

interface PrintRunResultsParams {
  results: RunResults;
}

interface OpenDashboardParams {
  url: string;
}

interface PublicTargetParams {
  appUrl: string;
  isInteractive: boolean;
  yes: boolean;
  allowWrites: boolean;
}

interface StopEverythingParams {
  app: StartedApp | null;
  stack: LocalStack | null;
  /** Stops the local vision server; null when none started. */
  visionStop: (() => Promise<void>) | null;
}

interface ExitCodeParams {
  results: RunResults;
  failOnProblems: boolean;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** `git rev-parse --show-toplevel` without a shell; null when `cwd` is not inside a git repository. */
export function findRepoRoot({ cwd }: { cwd: string }): string | null {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const root = result.status === 0 ? result.stdout.trim() : "";
  return root === "" ? null : root;
}

/**
 * The folder a run is scoped to. A git root wins; a public run in a plain folder runs against that
 * folder; a local run needs the repository it detects and starts.
 */
export function runScopeFor({ gitRoot, cwd, targetMode }: RunScopeParams): RunScope {
  if (gitRoot !== null) {
    return { kind: "ok", repoPath: gitRoot };
  }
  if (targetMode === "public") {
    return { kind: "ok", repoPath: cwd };
  }
  return { kind: "needs-git" };
}

/** `sentra.config.json` at the repository root, or every default when the file is absent. */
export function readCliConfig({ repoPath }: { repoPath: string }): ReadCliConfigResult {
  const path = join(repoPath, CONFIG_FILE);
  if (!existsSync(path)) {
    return { kind: "ok", config: CliConfigSchema.parse({}) };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return { kind: "failed", message: `${CONFIG_FILE}: ${ROOT_ISSUE_PATH} ${messageOf(error)}` };
  }
  const parsed = CliConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const issuePath = issue?.path.join(".") || ROOT_ISSUE_PATH;
    return { kind: "failed", message: `${CONFIG_FILE}: ${issuePath} ${issue?.message ?? "invalid config"}` };
  }
  return { kind: "ok", config: parsed.data };
}

/**
 * Every `*.json` test file in `testsDir`, sorted by file name, with profiles narrowed to the enabled
 * customer types. A test with none of them left is reported in `skippedTestNames` instead of run.
 * A missing folder is a repository with no tests, not an error.
 */
export function loadRepoTests({ repoPath, testsDir, profiles }: LoadRepoTestsParams): LoadRepoTestsResult {
  const directory = join(repoPath, testsDir);
  if (!existsSync(directory)) {
    return { kind: "ok", tests: [], skippedTestNames: [] };
  }
  const files = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name)
    .sort();
  const enabled = new Set(profiles);
  const tests: HandTestFile[] = [];
  const skippedTestNames: string[] = [];
  for (const name of files) {
    const path = join(directory, name);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      return { kind: "failed", message: `${path}: ${messageOf(error)}` };
    }
    const parsed = HandTestFileSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const issuePath = issue?.path.join(".") || ROOT_ISSUE_PATH;
      return { kind: "failed", message: `${path}: ${issuePath} ${issue?.message ?? "invalid test file"}` };
    }
    const selected = parsed.data.profiles.filter((profile) => enabled.has(profile));
    if (selected.length === 0) {
      skippedTestNames.push(parsed.data.name);
      continue;
    }
    tests.push({ ...parsed.data, profiles: selected });
  }
  return { kind: "ok", tests, skippedTestNames };
}

/**
 * The one check used when the repository has no test files: the home page opens. Only profiles the
 * check can compile are kept: a repeat-action profile such as `impatient-user` needs its own
 * double-click step, and a profile with API fault rules such as `service-failure` needs a declared
 * disposable fixture. Both would fail plan compile, so they are dropped here.
 */
export function buildBasicHomeTest({ profiles, readyPath }: BuildBasicHomeTestParams): HandTestFile {
  const compilable = profiles.filter((id) => {
    const profile = getBuiltInProfile(id);
    return profile?.user.kind === "normal" && profile.apiRules.length === 0;
  });
  // Nothing compilable was requested: the home-page check still runs as the plain desktop customer.
  const selected = compilable.length > 0 ? compilable : DEFAULT_HOME_PROFILES;
  return HandTestFileSchema.parse({
    name: BASIC_TEST_NAME,
    profiles: selected,
    steps: [{ open: readyPath }],
  });
}

function customerTypeLabel({ profileId }: CustomerTypeLabelParams): string | null {
  const parsed = BuiltInProfileIdSchema.safeParse(profileId);
  return parsed.success ? CUSTOMER_TYPE_LABELS[parsed.data] : null;
}

function readFindings({ runFolder }: ReadFindingsParams): FindingRow[] {
  const rows: FindingRow[] = [];
  for (const folder of FINDINGS_FOLDERS) {
    const path = join(runFolder, folder, "findings.md");
    if (!existsSync(path)) {
      continue;
    }
    const parsed = parseFindingsMarkdown({ text: readFileSync(path, "utf8") });
    if (parsed.status === "ok") {
      rows.push(...parsed.value);
    }
  }
  return rows;
}

/**
 * Counts of one finished run: customer types and checks from `plan.json`, problems from the FAIL rows
 * of the functional and chaos findings. Every FAIL row keeps the customer type of its execution.
 */
export function readRunResults({ runFolder }: { runFolder: string }): ReadRunResultsResult {
  const planPath = join(runFolder, "plan.json");
  if (!existsSync(planPath)) {
    return { kind: "failed", message: `${planPath}: not found` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(planPath, "utf8"));
  } catch (error) {
    return { kind: "failed", message: `${planPath}: ${messageOf(error)}` };
  }
  const plan = ScenarioPlanSchema.safeParse(raw);
  if (!plan.success) {
    const issue = plan.error.issues[0];
    const issuePath = issue?.path.join(".") || ROOT_ISSUE_PATH;
    return { kind: "failed", message: `${planPath}: ${issuePath} ${issue?.message ?? "invalid plan"}` };
  }

  const labelByKey = new Map(
    plan.data.executions.map((execution) => [execution.executionKey, customerTypeLabel({ profileId: execution.profile.id })]),
  );
  const failures: RunFailure[] = readFindings({ runFolder })
    .filter((row) => row.status === "FAIL")
    .map((row) => ({
      executionKey: row.scenarioKey,
      customerTypeLabel: labelByKey.get(row.scenarioKey) ?? null,
      observed: row.observed,
    }));

  return {
    kind: "ok",
    results: {
      customerTypeCount: new Set(plan.data.executions.map((execution) => execution.profile.id)).size,
      checkCount: plan.data.executions.length,
      failures,
    },
  };
}

function plural({ count, noun }: { count: number; noun: string }): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function printRunResults({ results }: PrintRunResultsParams): void {
  const problems = results.failures.length === 0 ? "no problems" : plural({ count: results.failures.length, noun: "problem" });
  console.log(
    `Tested as ${plural({ count: results.customerTypeCount, noun: "customer type" })}: ${plural({ count: results.checkCount, noun: "check" })}, ${problems}`,
  );
  for (const failure of results.failures) {
    const label = failure.customerTypeLabel ?? "unknown customer type";
    const observed = failure.observed.length > MAX_OBSERVED_CHARS ? failure.observed.slice(0, MAX_OBSERVED_CHARS) : failure.observed;
    console.log(`  FAIL ${label}: ${failure.executionKey}: ${observed}`);
  }
}

function exitCodeFor({ results, failOnProblems }: ExitCodeParams): number {
  return results.failures.length > 0 && failOnProblems ? 1 : 0;
}

function localRunName(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${RUN_NAME_PREFIX}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/** One ownership question; the terminal is closed even when the user interrupts. */
async function askOwnership(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await terminal.question(question);
  } finally {
    terminal.close();
  }
}

/**
 * A deployed site is not ours: confirm ownership, refuse a bot wall and say what will be touched
 * before anything starts. False means the run must stop with code 2.
 */
async function preparePublicTarget({ appUrl, isInteractive, yes, allowWrites }: PublicTargetParams): Promise<boolean> {
  const ownership = await resolveOwnership({ isInteractive, yes, confirm: askOwnership });
  if (ownership.kind === "needs-yes") {
    console.error(ownership.message);
    return false;
  }
  if (ownership.kind === "declined") {
    console.error(DECLINED_MESSAGE);
    return false;
  }
  const firstLoad = await checkFirstLoad({ appUrl });
  if (firstLoad.kind === "blocked") {
    console.error(BOT_PROTECTION_MESSAGE);
    return false;
  }
  const label = formatLiveSiteLabel({ targetMode: "public", appUrl, allowWrites });
  if (label !== null) {
    console.log(label);
  }
  if (allowWrites) {
    console.log(ALLOW_WRITES_WARNING);
  }
  return true;
}

/** Opening the dashboard is a convenience: a missing desktop handler must not stop the run. */
function openDashboard({ url }: OpenDashboardParams): void {
  try {
    const opener = fileOpenerCommand({ path: url });
    const child = spawn(opener.command, opener.args, { detached: true, stdio: "ignore" });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // Ignored on purpose.
  }
}

/** The app first, then the stack: the runner is still needed to close a run that is under way. */
async function stopEverything({ app, stack, visionStop }: StopEverythingParams): Promise<void> {
  if (app !== null) {
    try {
      await app.stop();
    } catch {
      // Already gone.
    }
  }
  if (stack !== null) {
    try {
      await stack.stop();
    } catch {
      // Already closed.
    }
  }
  if (visionStop !== null) {
    try {
      await visionStop();
    } catch {
      // Already stopped.
    }
  }
}

/** Same platform split as `scripts/start.mjs`. */
function stopSignals(): NodeJS.Signals[] {
  return IS_WINDOWS ? ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] : ["SIGINT", "SIGTERM"];
}

function waitForStopSignal(): Promise<void> {
  return new Promise((done) => {
    const signals = stopSignals();
    const onSignal = (): void => {
      for (const signal of signals) {
        process.off(signal, onSignal);
      }
      done();
    };
    for (const signal of signals) {
      process.on(signal, onSignal);
    }
  });
}

export async function runLocal({ cwd, args, assetsDir }: RunLocalParams): Promise<number> {
  const gitRoot = findRepoRoot({ cwd });

  // A public run in a plain folder still reads the config that folder carries; a local run reads it
  // from the repository it is about to detect and start.
  const configResult = readCliConfig({ repoPath: gitRoot ?? cwd });
  if (configResult.kind === "failed") {
    console.error(configResult.message);
    return 2;
  }
  const config = configResult.config;

  const givenUrl = args.url ?? config.url ?? null;
  if (givenUrl !== null) {
    const parsedUrl = TargetUrlSchema.safeParse(givenUrl);
    if (!parsedUrl.success) {
      console.error(`${INVALID_URL_MESSAGE} ${givenUrl}`);
      return 2;
    }
  }
  const targetMode: TargetMode = givenUrl === null ? "local" : targetModeForUrl(givenUrl);

  const scope = runScopeFor({ gitRoot, cwd, targetMode });
  if (scope.kind === "needs-git") {
    console.error(NEEDS_GIT_MESSAGE);
    return 2;
  }
  const repoPath = scope.repoPath;

  if (givenUrl !== null && targetMode === "public") {
    const ready = await preparePublicTarget({
      appUrl: givenUrl,
      isInteractive: isInteractiveTerminal(),
      yes: args.yes,
      allowWrites: args.allowWrites,
    });
    if (!ready) {
      return 2;
    }
  }

  let app: StartedApp | null = null;
  let stack: LocalStack | null = null;
  let visionStop: (() => Promise<void>) | null = null;
  let declaresPortEnv = false;
  let appUrl: string;
  let startCommand: string;

  /**
   * A run asked for from the loopback dashboard. Config and tests are read here, at request time,
   * because this command already owns the app, the runner and the dashboard: starting another one
   * would fight them.
   */
  const startDashboardRun = async ({ appUrl: targetUrl, targetMode: mode }: StartLocalRunParams): Promise<void> => {
    const dashboardConfig = readCliConfig({ repoPath });
    if (dashboardConfig.kind === "failed") {
      throw new Error(dashboardConfig.message);
    }
    const runConfig = dashboardConfig.config;
    const loaded = loadRepoTests({ repoPath, testsDir: runConfig.testsDir, profiles: runConfig.profiles });
    if (loaded.kind === "failed") {
      throw new Error(loaded.message);
    }
    const tests =
      loaded.tests.length > 0
        ? loaded.tests
        : [buildBasicHomeTest({ profiles: runConfig.profiles, readyPath: runConfig.readyPath })];
    const browser = await ensureBrowser({ log: (message) => console.log(message) });
    if (browser.kind === "failed") {
      throw new Error(browser.hint === browser.reason ? browser.reason : `${browser.reason} ${browser.hint}`);
    }
    const run = await runHandTests({
      tests,
      appUrl: targetUrl,
      repoPath,
      name: `dashboard-${Date.now().toString(36)}`,
      startCommand: mode === "public" ? "" : (runConfig.startCommand ?? PLACEHOLDER_START_COMMAND),
      requestedSlots: mode === "public" ? PUBLIC_SLOTS : REQUESTED_SLOTS,
      headed: args.headed,
      recalibrate: false,
      printDemoHints: false,
      dashboardUrl: null,
      visionUrl: null,
      visionUnavailableReason: "off",
      targetMode: mode,
      allowWrites: false,
    });
    if (run.kind === "failed") {
      throw new Error(`[${run.code}] ${run.message}`);
    }
    console.log(`Run folder: ${run.runFolder}`);
    if (run.totalsLine !== null) {
      console.log(run.totalsLine);
    }
  };

  try {
    if (givenUrl !== null) {
      appUrl = givenUrl;
      startCommand = targetMode === "public" ? "" : (config.startCommand ?? PLACEHOLDER_START_COMMAND);
    } else {
      const detection = detectApp({ repoPath, config });
      if (detection.kind === "not-found") {
        console.error(detection.reason);
        console.error(detection.hint);
        return 2;
      }
      const port = await findFreePort();
      const command = substitutePort({ command: detection.app.startCommandTemplate, port });
      console.log(`Detected ${detection.app.framework} app, starting \`${command}\` on port ${port}`);
      for (const warning of detection.app.warnings) {
        console.log(`Warning: ${warning}`);
      }
      const started = await startApp({
        // `detectApp` reports the config's repository-relative folder; the child needs an absolute cwd.
        app: { ...detection.app, appDir: resolve(repoPath, detection.app.appDir) },
        port,
        readyPath: config.readyPath,
        timeoutMs: config.startupTimeoutMs,
      });
      if (started.kind === "failed") {
        console.error(`The app did not answer within ${config.startupTimeoutMs / 1000} seconds. Last output:`);
        if (started.tail.length === 0) {
          console.error(`  ${started.reason}`);
        }
        for (const line of started.tail) {
          console.error(`  ${line}`);
        }
        return 2;
      }
      app = started;
      appUrl = started.url;
      startCommand = detection.app.startCommandTemplate;
      declaresPortEnv = detection.app.portBinding === "env";
    }

    const browser = await ensureBrowser({ log: (message) => console.log(message) });
    if (browser.kind === "failed") {
      console.error(browser.reason);
      if (browser.hint !== browser.reason) {
        console.error(browser.hint);
      }
      return 2;
    }
    console.log(browser.kind === "chrome" ? `Browser: Google Chrome ${browser.version}` : `Browser: Chromium ${browser.version}`);

    stack = await startLocalStack({
      repoPath,
      dashboardDir: join(assetsDir, DASHBOARD_FOLDER),
      serveDashboard: true,
      startRun: startDashboardRun,
    });
    if (args.open !== false && stack.dashboardUrl !== null) {
      openDashboard({ url: stack.dashboardUrl });
      console.log(`Dashboard: ${stack.dashboardUrl}`);
    }

    const loaded = loadRepoTests({ repoPath, testsDir: config.testsDir, profiles: config.profiles });
    if (loaded.kind === "failed") {
      console.error(loaded.message);
      return 2;
    }
    for (const name of loaded.skippedTestNames) {
      console.log(`skipped ${name}: none of its customer types are enabled`);
    }
    let tests = loaded.tests;
    if (tests.length === 0) {
      tests = [buildBasicHomeTest({ profiles: config.profiles, readyPath: config.readyPath })];
      console.log(`No tests in ${config.testsDir}/. Ran a basic home-page check. Add tests: see the README.`);
    }

    // Decision 7: the model is ensured after the tests are known and before `run init`.
    const vision = await ensureVision({
      tests,
      localModel: config.ai.localModel,
      noAi: args.noAi === true,
    });
    if (vision.notice !== null) {
      console.log(vision.notice);
    }
    if (vision.kind === "ready") {
      visionStop = vision.stop;
    }

    const run = await runHandTests({
      tests,
      appUrl,
      repoPath,
      name: localRunName(),
      startCommand,
      requestedSlots: targetMode === "public" ? PUBLIC_SLOTS : REQUESTED_SLOTS,
      headed: args.headed,
      recalibrate: args.recalibrate,
      targetMode,
      allowWrites: args.allowWrites,
      declaresPortEnv,
      printDemoHints: false,
      dashboardUrl: stack.dashboardUrl,
      visionUrl: vision.kind === "ready" ? vision.url : null,
      visionUnavailableReason: vision.kind === "ready" ? null : vision.reason,
    });
    if (run.kind === "failed") {
      console.error(`[${run.code}] ${run.message}`);
      return 2;
    }

    const read = readRunResults({ runFolder: run.runFolder });
    if (read.kind === "failed") {
      console.error(read.message);
      return 2;
    }
    printRunResults({ results: read.results });
    console.log(run.reportPath === null ? REPORT_NOT_BUILT : `Report: ${run.reportPath}`);

    // The re-run subset the prompt would need does not exist yet, so a run tells the user to install.
    const gaps = readHealingGaps({ runFolder: run.runFolder });
    if (gaps.length > 0 && vision.kind === "unavailable") {
      console.log(healingHintLine({ count: gaps.length, installHint: vision.installHint }));
    }

    const exitCode = exitCodeFor({ results: read.results, failOnProblems: config.failOnProblems });
    if (args.once) {
      return exitCode;
    }
    console.log(KEEP_OPEN_MESSAGE);
    await waitForStopSignal();
    if (IS_WINDOWS) {
      // Ctrl-C already reached the app's console: let it exit before the tree is killed.
      await sleep(WINDOWS_CTRL_C_GRACE_MS);
    }
    return exitCode;
  } catch (error) {
    console.error(`[unexpected] ${messageOf(error)}`);
    return 2;
  } finally {
    await stopEverything({ app, stack, visionStop });
  }
}
