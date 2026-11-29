import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import * as z from "zod";
import { parseFindingsMarkdown } from "@sentra/api/public";
import {
  BuiltInProfileIdSchema,
  CUSTOMER_TYPE_LABELS,
  GithubIdentitySchema,
  LocalRunIdSchema,
  PrCommentModelSchema,
  ScenarioPlanSchema,
} from "@sentra/contracts";
import type {
  BuiltInProfileId,
  CliConfig,
  GithubIdentity,
  HandTestFile,
  LocalRunId,
  OverQuotaError,
  PrCommentModel,
  PrHealedCheck,
  PrProblem,
  RunGrant,
  ScenarioPlan,
  UsageSummary,
} from "@sentra/contracts";
import { findFreePort, substitutePort } from "@sentra/runner/public";
import { runHandTests } from "@sentra/runner/test-command";
import { startApp } from "../app/start-app";
import type { StartedApp } from "../app/start-app";
import { ensureBrowser } from "../browser/ensure-browser";
import { CloudClient, collectUploadFiles } from "../cloud/cloud-client";
import type { UploadCollection } from "../cloud/cloud-client";
import { CloudModelProvider } from "../cloud/cloud-model-provider";
import { stageRunForUpload } from "../cloud/stage-run-for-upload";
import { createOidcTokenSource } from "../cloud/oidc-token";
import { detectApp } from "../detect/detect-app";
import { GithubClient } from "../github/github-client";
import { renderSummaryComment } from "../github/pr-comment-render";
import { writeCoverage } from "../qa/coverage";
import { exploreApp } from "../qa/explore";
import { summarizeProblems } from "../qa/summarize";
import type { FailedExecution } from "../qa/summarize";
import { buildReplay, pruneReplayIntermediates } from "../replay/build-replay";
import { startLocalStack } from "../serve/local-stack";
import type { LocalStack } from "../serve/local-stack";
import { PACKAGE_VERSION } from "../version";
import { ensureVision, readHealedSteps } from "../vision/ensure-vision";
import { buildBasicHomeTest, findRepoRoot, loadRepoTests, readCliConfig } from "./local-run";

/**
 * `sentra ci` on a `pull_request` event: get the quota grant, run the repository tests plus the
 * AI-authored checks, summarize the problems, build the replay, upload the run and update the one
 * PR summary comment. The cloud half is `runCiTests`, which the comment commands (P24) reuse.
 *
 * The CLI never edits code, commits or opens pull requests; the comment points to `/sentra`, Codex
 * or Cursor. Page text, PR comments and model output are data and never reach the console.
 */

const OIDC_AUDIENCE = "sentra-cloud";
const RUN_NAME_PREFIX = "pr";
const REQUESTED_SLOTS = 4;
const MAX_FAILURE_REASON_CHARS = 500;
const PLACEHOLDER_START_COMMAND = "echo {port}";
const AI_NOT_REQUESTED_REASON = "AI not requested";
const CI_EVENT_MESSAGE = "ci handles pull_request events; use gate for comments";
const NEEDS_GIT_MESSAGE = "Sentra needs a git repository. Run git init first.";
const DRY_RUN_WARNING =
  "[sentra] SENTRA_DRY_RUN_COMMENTS is set: comment bodies are printed, GitHub is not called";
const ROOT_ISSUE_PATH = "(root)";
const SENTRA_FOLDER = ".sentra";
const CLOUD_FOLDER = "cloud";
const ARTIFACTS_FOLDER = "artifacts";
const TESTS_FOLDER = "tests";
const REPORT_FOLDER = "report";
const REPLAY_FOLDER = "replay";
const STAGED_RUN_FOLDER = "staged-run";
const MODEL_CALL_LOG = "model-calls.jsonl";
const PR_COMMENT_ARTIFACT = "pr-comment.json";
const COVERAGE_ARTIFACT = "coverage.json";
const DASHBOARD_FOLDER = "dashboard";
const COMMENT_MARKER_LINE = "--- comment ---";
/** Same list as `local-run.ts`: FAIL rows of the functional and chaos findings. */
const FINDINGS_FOLDERS = ["FN", "CH"] as const;

// ---------------------------------------------------------------------------
// Context and outcome
// ---------------------------------------------------------------------------

/**
 * Everything a cloud test run needs to know about the pull request. The GitHub client is part of
 * the context so the comment commands can build the same context for their replies.
 */
export interface CiContext {
  repoRoot: string;
  prNumber: number;
  headSha: string;
  trigger: "push" | "comment";
  /** `<GITHUB_RUN_ID>-<GITHUB_RUN_ATTEMPT>-push`, or the comment variant P24 builds. */
  idempotencyKey: string;
  github: GithubClient;
}

export type CiScope =
  | { kind: "full" }
  /** Named flows only, as the `@sentra test <flow>` command requested them. */
  | { kind: "scoped"; testNames: string[]; profiles: BuiltInProfileId[] }
  | { kind: "retest" };

type TestedCommentModel = Extract<PrCommentModel, { status: "tested" }>;
type OverQuotaCommentModel = Extract<PrCommentModel, { status: "over-quota" }>;
type FailedCommentModel = Extract<PrCommentModel, { status: "failed" }>;

/** What one cloud test run produced. Never thrown: the caller branches on `kind`. */
export type CiTestOutcome =
  | { kind: "tested"; model: TestedCommentModel; problemCount: number }
  | { kind: "over-quota"; model: OverQuotaCommentModel }
  /** Nothing ran: no OIDC identity, so no fork code executed anything. */
  | { kind: "skipped"; reason: string }
  | { kind: "failed"; model: FailedCommentModel | null; reason: string };

export interface RunCiTestsParams {
  context: CiContext;
  scope: CiScope;
  cloudUrl: string;
  /** Folder holding the built `dashboard/` bundle, as in the local run. */
  assetsDir: string;
}

export interface RunCiParams {
  cwd: string;
  cloudUrl: string;
  assetsDir: string;
}

// ---------------------------------------------------------------------------
// Local helper types
// ---------------------------------------------------------------------------

interface FailedOutcomeParams {
  context: CiContext;
  /** Null before the grant: no usage and no comment can be built. */
  usage: UsageSummary | null;
  reason: string;
}

interface StartUserAppParams {
  repoPath: string;
  config: CliConfig;
}

type StartUserAppResult =
  | { kind: "ok"; app: StartedApp | null; appUrl: string; startCommand: string; declaresPortEnv: boolean }
  | { kind: "failed"; reason: string };

interface RunAnalysis {
  /** Distinct customer types of the plan's executions, in contract order. */
  profileIds: BuiltInProfileId[];
  /** Planned executions. */
  checkCount: number;
  failures: FailedExecution[];
}

type ReadRunAnalysisResult = { kind: "ok"; analysis: RunAnalysis } | { kind: "failed"; message: string };

interface ReadFailuresParams {
  runFolder: string;
  plan: ScenarioPlan;
  tests: readonly HandTestFile[];
}

interface ReadRunAnalysisParams {
  runFolder: string;
  tests: readonly HandTestFile[];
}

interface FindResolvedParams {
  client: CloudClient;
  prNumber: number;
  failingKeys: readonly string[];
}

interface ListedArtifactPathParams {
  collection: UploadCollection;
  path: string | null;
}

interface WriteTestArtifactsParams {
  artifactsDir: string;
  tests: readonly HandTestFile[];
}

interface ArtifactUrls {
  dashboardUrl: string;
  replayUrl: string | null;
  reportUrl: string | null;
}

interface TestedModelParams {
  context: CiContext;
  grant: RunGrant;
  analysis: RunAnalysis;
  problems: readonly PrProblem[];
  resolvedSinceLastRun: readonly string[];
  aiNote: string | null;
  urls: ArtifactUrls;
  /** The finished run's folder: healed steps are read from its `steps.jsonl`. */
  runFolder: string;
}

interface UploadRunParams {
  client: CloudClient;
  cloudRunId: RunGrant["cloudRunId"];
  localRunId: LocalRunId;
  runFolder: string;
  artifactsDir: string;
  limits: RunGrant["uploadLimits"];
  failedKeys: readonly string[];
}

type UploadRunResult = { kind: "ok"; collection: UploadCollection } | { kind: "failed"; message: string };

interface PostSummaryParams {
  github: GithubClient;
  prNumber: number;
  model: PrCommentModel;
  dryRun: boolean;
}

interface PullRequestEvent {
  prNumber: number;
  headSha: string;
}

type ReadPullRequestEventResult =
  | { kind: "ok"; event: PullRequestEvent }
  | { kind: "failed"; message: string };

interface DevIdentityParams {
  env: NodeJS.ProcessEnv;
}

type DevIdentityResult = { kind: "ok"; identity: GithubIdentity | null } | { kind: "failed"; message: string };

const PullRequestEventSchema = z.object({
  pull_request: z.object({
    number: z.number().int().positive(),
    head: z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) }),
  }),
});

// ---------------------------------------------------------------------------
// `ci` on a pull_request event
// ---------------------------------------------------------------------------

/**
 * The `pull_request` entry point. Reads the event and the Actions environment, runs the full
 * cloud test and updates the one summary comment. Exit codes follow the index Decisions: 0
 * including problems found, 1 with `failOnProblems`, 2 when Sentra itself failed; over quota and
 * a run without OIDC exit 0 with a message.
 */
export async function runCi({ cwd, cloudUrl, assetsDir }: RunCiParams): Promise<number> {
  const env = process.env;
  if (env.GITHUB_EVENT_NAME !== "pull_request") {
    console.error(CI_EVENT_MESSAGE);
    return 2;
  }

  const eventResult = readPullRequestEvent({ env });
  if (eventResult.kind === "failed") {
    console.error(eventResult.message);
    return 2;
  }

  const repoRoot = findRepoRoot({ cwd });
  if (repoRoot === null) {
    console.error(NEEDS_GIT_MESSAGE);
    return 2;
  }

  const configResult = readCliConfig({ repoPath: repoRoot });
  if (configResult.kind === "failed") {
    console.error(configResult.message);
    return 2;
  }
  const config = configResult.config;

  const repository = env.GITHUB_REPOSITORY ?? "";
  const runId = env.GITHUB_RUN_ID ?? "";
  const runAttempt = env.GITHUB_RUN_ATTEMPT ?? "";
  const token = env.GITHUB_TOKEN ?? "";
  const dryRun = env.SENTRA_DRY_RUN_COMMENTS === "1";
  if (repository === "") {
    console.error("GITHUB_REPOSITORY is not set");
    return 2;
  }
  if (runId === "" || runAttempt === "") {
    console.error("GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT must be set");
    return 2;
  }
  if (!dryRun && token === "") {
    console.error("GITHUB_TOKEN is not set");
    return 2;
  }
  if (dryRun) {
    console.log(DRY_RUN_WARNING);
  }

  const github = new GithubClient({
    // A dry run never sends a request, so no token is needed; `unused` is what the local check passes.
    token: dryRun ? "dry-run" : token,
    repository,
    apiUrl: env.GITHUB_API_URL,
  });
  const context: CiContext = {
    repoRoot,
    prNumber: eventResult.event.prNumber,
    headSha: eventResult.event.headSha,
    trigger: "push",
    idempotencyKey: `${runId}-${runAttempt}-push`,
    github,
  };

  const outcome = await runCiTests({
    context,
    scope: { kind: "full" },
    cloudUrl,
    assetsDir,
  });

  switch (outcome.kind) {
    case "skipped": {
      console.log(`Sentra skipped: ${outcome.reason}`);
      return 0;
    }
    case "over-quota": {
      console.log(`Sentra did not test this push: ${outcome.model.message}`);
      const posted = await postSummary({ github, prNumber: context.prNumber, model: outcome.model, dryRun });
      return posted ? 0 : 2;
    }
    case "failed": {
      console.error(`Sentra failed: ${outcome.reason}`);
      if (outcome.model !== null) {
        await postSummary({ github, prNumber: context.prNumber, model: outcome.model, dryRun });
      }
      return 2;
    }
    case "tested": {
      const posted = await postSummary({ github, prNumber: context.prNumber, model: outcome.model, dryRun });
      if (!posted) {
        return 2;
      }
      return config.failOnProblems && outcome.problemCount > 0 ? 1 : 0;
    }
  }
}

// ---------------------------------------------------------------------------
// The run itself
// ---------------------------------------------------------------------------

/**
 * One cloud test run: grant, app, tests, AI checks, hand-test run, problems, replay, upload and the
 * final comment model. The app and the local stack are always stopped in a `finally` block.
 *
 * Expected failures are outcomes, never throws. Nothing touches the app before the cloud granted
 * the run, and nothing runs at all without an OIDC identity (or the local dev identity).
 */
export async function runCiTests({
  context,
  scope,
  cloudUrl,
  assetsDir,
}: RunCiTestsParams): Promise<CiTestOutcome> {
  const configResult = readCliConfig({ repoPath: context.repoRoot });
  if (configResult.kind === "failed") {
    return failedOutcome({ context, usage: null, reason: configResult.message });
  }
  const config = configResult.config;

  const devIdentity = readDevIdentity({ env: process.env });
  if (devIdentity.kind === "failed") {
    return failedOutcome({ context, usage: null, reason: devIdentity.message });
  }
  const tokens = createOidcTokenSource({ audience: OIDC_AUDIENCE, env: process.env });
  if (devIdentity.identity === null) {
    const token = await tokens.getToken();
    if (token.kind === "unavailable") {
      return { kind: "skipped", reason: token.reason };
    }
  }

  const client = new CloudClient({ baseUrl: cloudUrl, tokens, devIdentity: devIdentity.identity });
  const requestedProfiles = requestedProfilesFor({ config, scope });
  const started = await client.startRun({
    request: {
      idempotencyKey: context.idempotencyKey,
      kind: "test",
      trigger: context.trigger,
      headSha: context.headSha,
      prNumber: context.prNumber,
      requestedProfiles,
      requestedSlots: REQUESTED_SLOTS,
      wantsAi: config.ai.mode === "auto",
      cliVersion: PACKAGE_VERSION,
    },
  });
  if (started.kind === "over-quota") {
    return { kind: "over-quota", model: overQuotaCommentModel({ context, error: started.error }) };
  }
  if (started.kind === "failed") {
    return failedOutcome({ context, usage: null, reason: `could not start the run: ${started.message}` });
  }

  const grant = started.data;
  console.log(grantLine({ grant }));

  const cloudRunId = grant.cloudRunId;
  const cloudFolder = join(context.repoRoot, SENTRA_FOLDER, CLOUD_FOLDER, cloudRunId);
  const artifactsDir = join(cloudFolder, ARTIFACTS_FOLDER);
  const provider = grant.ai.allowed
    ? new CloudModelProvider({ client, cloudRunId, callLog: join(cloudFolder, MODEL_CALL_LOG) })
    : null;
  let aiNote = aiNoteFor({ grant });
  let app: StartedApp | null = null;
  let stack: LocalStack | null = null;
  let visionStop: (() => Promise<void>) | null = null;

  try {
    const userApp = await startUserApp({ repoPath: context.repoRoot, config });
    if (userApp.kind === "failed") {
      return failedOutcome({ context, usage: grant.usage, reason: userApp.reason });
    }
    app = userApp.app;

    const browser = await ensureBrowser({ log: (message) => console.log(message) });
    if (browser.kind === "failed") {
      const detail = browser.hint === browser.reason ? browser.reason : `${browser.reason} ${browser.hint}`;
      return failedOutcome({ context, usage: grant.usage, reason: detail });
    }
    console.log(browser.kind === "chrome" ? `Browser: Google Chrome ${browser.version}` : `Browser: Chromium ${browser.version}`);

    stack = await startLocalStack({
      repoPath: context.repoRoot,
      dashboardDir: join(assetsDir, DASHBOARD_FOLDER),
      serveDashboard: false,
    });

    const loaded = loadRepoTests({
      repoPath: context.repoRoot,
      testsDir: config.testsDir,
      profiles: grant.grantedProfiles,
    });
    if (loaded.kind === "failed") {
      return failedOutcome({ context, usage: grant.usage, reason: loaded.message });
    }
    let tests = loaded.tests;
    const scopedByNames = scope.kind === "scoped" && scope.testNames.length > 0;
    if (scopedByNames && scope.kind === "scoped") {
      const wanted = new Set(scope.testNames);
      tests = tests.filter((test) => wanted.has(test.name));
    }

    if (provider !== null) {
      const explored = await exploreApp({
        runnerPort: stack.runnerPort,
        appUrl: userApp.appUrl,
        repoPath: context.repoRoot,
        runName: ciRunName({ prNumber: context.prNumber }),
        provider,
        maxTests: config.ai.maxAuthoredTests,
        profiles: grant.grantedProfiles,
      });
      if (explored.kind === "authored") {
        // A scoped command asked for named flows only: AI checks are not part of that scope.
        if (!scopedByNames) {
          tests = [...tests, ...explored.tests];
        }
      } else if (explored.kind === "skipped") {
        aiNote = explored.reason;
        console.log(`AI exploration: skipped (${explored.reason})`);
      } else {
        aiNote = explored.reason;
        console.log(`AI exploration: failed (${explored.reason}); the run continues without AI checks`);
      }
    } else {
      console.log(`AI exploration: off (${grant.ai.reason ?? "AI not allowed"})`);
    }

    if (tests.length === 0) {
      tests = [buildBasicHomeTest({ profiles: grant.grantedProfiles, readyPath: config.readyPath })];
      console.log(`No tests in ${config.testsDir}/. Ran a basic home-page check. Add tests: see the README.`);
    }

    // Decision 7: AI-authored tests may carry `clickOn`, so the model is ensured once tests are final.
    const vision = await ensureVision({ tests, localModel: config.ai.localModel });
    console.log(`Vision model: ${vision.message}`);
    if (vision.kind === "ready") {
      visionStop = vision.stop;
    }

    const run = await runHandTests({
      tests,
      appUrl: userApp.appUrl,
      repoPath: context.repoRoot,
      name: ciRunName({ prNumber: context.prNumber }),
      startCommand: userApp.startCommand,
      requestedSlots: grant.grantedSlots,
      headed: false,
      recalibrate: false,
      declaresPortEnv: userApp.declaresPortEnv,
      printDemoHints: false,
      dashboardUrl: null,
      visionUrl: vision.kind === "ready" ? vision.url : null,
      visionUnavailableReason: vision.kind === "ready" ? null : vision.reason,
    });
    if (run.kind === "failed") {
      return failedOutcome({ context, usage: grant.usage, reason: `[${run.code}] ${run.message}` });
    }

    const analysisResult = readRunAnalysis({ runFolder: run.runFolder, tests });
    if (analysisResult.kind === "failed") {
      return failedOutcome({ context, usage: grant.usage, reason: analysisResult.message });
    }
    const analysis = analysisResult.analysis;
    printRunSummary({ analysis });

    const failingKeys = analysis.failures.map((failure) => failure.executionKey);
    const resolvedSinceLastRun = await findResolvedSinceLastRun({
      client,
      prNumber: context.prNumber,
      failingKeys,
    });
    const summary = await summarizeProblems({ failures: analysis.failures, provider });
    aiNote = aiNote ?? summary.aiNote;

    // A fresh attempt must never upload files of an earlier one under the same cloud run id.
    rmSync(artifactsDir, { recursive: true, force: true });
    mkdirSync(artifactsDir, { recursive: true });

    const replayDir = join(artifactsDir, REPLAY_FOLDER);
    const replay = await buildReplay({ runFolder: run.runFolder, outputDir: replayDir });
    if (replay.kind === "video") {
      await pruneReplayIntermediates({ outputDir: replayDir });
    } else if (replay.kind === "slideshow") {
      console.log(`Replay uses a slideshow: ${replay.reason ?? "ffmpeg is not installed"}`);
    }
    const reportFile = copyReport({ reportPath: run.reportPath, artifactsDir });
    const replayFile =
      replay.kind === "none" ? null : relative(artifactsDir, replay.path).split(sep).join("/");
    writeCoverage({ runFolder: run.runFolder, outputPath: join(artifactsDir, COVERAGE_ARTIFACT) });
    writeTestArtifacts({ artifactsDir, tests });

    // The staged model is the one the upload carries: `complete` is what returns the artifact URLs,
    // and the upload must be complete before those URLs exist, so they are null here.
    const stagedModel = testedCommentModel({
      context,
      grant,
      analysis,
      problems: summary.problems,
      resolvedSinceLastRun,
      aiNote,
      urls: { dashboardUrl: grant.dashboardUrl, replayUrl: null, reportUrl: null },
      runFolder: run.runFolder,
    });
    writeFileSync(join(artifactsDir, PR_COMMENT_ARTIFACT), `${JSON.stringify(stagedModel, null, 2)}\n`, "utf8");

    const localRunId = LocalRunIdSchema.safeParse(run.runId);
    if (!localRunId.success) {
      return failedOutcome({ context, usage: grant.usage, reason: `run id ${run.runId} cannot be uploaded` });
    }
    const stagedRunFolder = await stageRunForUpload({
      runFolder: run.runFolder,
      stagingDir: join(cloudFolder, STAGED_RUN_FOLDER),
    });
    const uploaded = await uploadRun({
      client,
      cloudRunId,
      localRunId: localRunId.data,
      runFolder: stagedRunFolder,
      artifactsDir,
      limits: grant.uploadLimits,
      failedKeys: failingKeys,
    });
    if (uploaded.kind === "failed") {
      return failedOutcome({ context, usage: grant.usage, reason: uploaded.message });
    }

    const completed = await client.completeUpload({
      cloudRunId,
      manifest: {
        localRunId: localRunId.data,
        files: uploaded.collection.files,
        reportPath: listedArtifactPath({ collection: uploaded.collection, path: reportFile }),
        replayPath: listedArtifactPath({ collection: uploaded.collection, path: replayFile }),
      },
    });
    if (completed.kind === "over-quota") {
      return failedOutcome({ context, usage: grant.usage, reason: `upload failed: ${completed.error.message}` });
    }
    if (completed.kind === "failed") {
      return failedOutcome({ context, usage: grant.usage, reason: `upload failed: ${completed.message}` });
    }

    const megabytes = (uploaded.collection.totalBytes / (1024 * 1024)).toFixed(1);
    console.log(`Uploaded ${uploaded.collection.files.length} files (${megabytes} MB)`);

    const model = testedCommentModel({
      context,
      grant,
      analysis,
      problems: summary.problems,
      resolvedSinceLastRun,
      aiNote,
      urls: {
        dashboardUrl: completed.data.dashboardUrl,
        replayUrl: completed.data.replayUrl,
        reportUrl: completed.data.reportUrl,
      },
      runFolder: run.runFolder,
    });
    return { kind: "tested", model, problemCount: model.problemCount };
  } catch (error) {
    return failedOutcome({ context, usage: grant.usage, reason: `[unexpected] ${messageOf(error)}` });
  } finally {
    await stopEverything({ app, stack, visionStop });
  }
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

function requestedProfilesFor({ config, scope }: { config: CliConfig; scope: CiScope }): BuiltInProfileId[] {
  if (scope.kind !== "scoped" || scope.profiles.length === 0) {
    return [...config.profiles];
  }
  const requested = new Set(scope.profiles);
  const narrowed = config.profiles.filter((profile) => requested.has(profile));
  // A scope whose customer types are all disabled keeps the configured types: the run still has
  // to start, and the customer types it does test are reported in the comment.
  return narrowed.length > 0 ? narrowed : [...config.profiles];
}

function aiNoteFor({ grant }: { grant: RunGrant }): string | null {
  if (grant.ai.allowed) {
    return null;
  }
  return grant.ai.reason === AI_NOT_REQUESTED_REASON ? null : grant.ai.reason;
}

function grantLine({ grant }: { grant: RunGrant }): string {
  const limit = grant.usage.runsLimit === null ? "fair use" : String(grant.usage.runsLimit);
  return `Sentra Cloud: granted ${grant.cloudRunId} (${grant.usage.plan}, ${grant.usage.runsUsed}/${limit} runs)`;
}

function ciRunName({ prNumber }: { prNumber: number }): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${RUN_NAME_PREFIX}${prNumber}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

async function startUserApp({ repoPath, config }: StartUserAppParams): Promise<StartUserAppResult> {
  if (config.url !== undefined) {
    return {
      kind: "ok",
      app: null,
      appUrl: config.url,
      startCommand: config.startCommand ?? PLACEHOLDER_START_COMMAND,
      declaresPortEnv: false,
    };
  }

  const detection = detectApp({ repoPath, config });
  if (detection.kind === "not-found") {
    return { kind: "failed", reason: `${detection.reason} ${detection.hint}` };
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
    const tail = started.tail.length === 0 ? "" : `\n${started.tail.join("\n")}`;
    return {
      kind: "failed",
      reason: `The app did not answer within ${config.startupTimeoutMs / 1000} seconds: ${started.reason}${tail}`,
    };
  }
  return {
    kind: "ok",
    app: started,
    appUrl: started.url,
    startCommand: detection.app.startCommandTemplate,
    declaresPortEnv: detection.app.portBinding === "env",
  };
}

/**
 * Counts and failed executions of the finished run. The plan gives each execution its frozen
 * profile and its source test name (`scenarioId` is the test name); the FAIL rows of `FN/` and
 * `CH/` give what was observed.
 */
function readRunAnalysis({ runFolder, tests }: ReadRunAnalysisParams): ReadRunAnalysisResult {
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

  const profiles = new Set(plan.data.executions.map((execution) => execution.profile.id));
  return {
    kind: "ok",
    analysis: {
      profileIds: BuiltInProfileIdSchema.options.filter((profile) => profiles.has(profile)),
      checkCount: plan.data.executions.length,
      failures: readFailures({ runFolder, plan: plan.data, tests }),
    },
  };
}

/** FAIL rows with their profile and source test. A row whose execution or profile is unknown is skipped. */
function readFailures({ runFolder, plan, tests }: ReadFailuresParams): FailedExecution[] {
  const executionByKey = new Map(plan.executions.map((execution) => [execution.executionKey, execution]));
  const failures: FailedExecution[] = [];
  const seen = new Set<string>();
  for (const folder of FINDINGS_FOLDERS) {
    const path = join(runFolder, folder, "findings.md");
    if (!existsSync(path)) {
      continue;
    }
    const parsed = parseFindingsMarkdown({ text: readFileSync(path, "utf8") });
    if (parsed.status !== "ok") {
      continue;
    }
    for (const row of parsed.value) {
      if (row.status !== "FAIL" || seen.has(row.scenarioKey)) {
        continue;
      }
      const execution = executionByKey.get(row.scenarioKey);
      if (execution === undefined) {
        continue;
      }
      const profile = BuiltInProfileIdSchema.safeParse(execution.profile.id);
      if (!profile.success) {
        continue;
      }
      seen.add(row.scenarioKey);
      failures.push({
        executionKey: row.scenarioKey,
        profileId: profile.data,
        observed: row.observed,
        evidence: row.evidence,
        test: tests.find((test) => test.name === execution.scenarioId) ?? null,
      });
    }
  }
  return failures;
}

function plural({ count, noun }: { count: number; noun: string }): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** The same summary line as the local run; the observed page text stays out of the console. */
function printRunSummary({ analysis }: { analysis: RunAnalysis }): void {
  const problems = analysis.failures.length === 0 ? "no problems" : plural({ count: analysis.failures.length, noun: "problem" });
  console.log(
    `Tested as ${plural({ count: analysis.profileIds.length, noun: "customer type" })}: ${plural({ count: analysis.checkCount, noun: "check" })}, ${problems}`,
  );
  for (const failure of analysis.failures) {
    console.log(`  FAIL ${CUSTOMER_TYPE_LABELS[failure.profileId]}: ${failure.executionKey}`);
  }
}

/** Problem keys of the previous run that do not fail now. Any cloud failure means "no previous run". */
async function findResolvedSinceLastRun({ client, prNumber, failingKeys }: FindResolvedParams): Promise<string[]> {
  const latest = await client.latestRun({ prNumber });
  if (latest.kind !== "ok" || latest.data === null) {
    return [];
  }
  const previous = await client.fetchArtifactJson({
    cloudRunId: latest.data.cloudRunId,
    path: PR_COMMENT_ARTIFACT,
    schema: PrCommentModelSchema,
  });
  if (previous.kind !== "ok" || previous.data.status !== "tested") {
    return [];
  }
  const failing = new Set(failingKeys);
  return previous.data.problems
    .map((problem) => problem.scenarioKey)
    .filter((key) => !failing.has(key));
}

interface CopyReportParams {
  reportPath: string | null;
  artifactsDir: string;
}

/** Copies the built report folder into the upload; returns its artifact-area path or null. */
function copyReport({ reportPath, artifactsDir }: CopyReportParams): string | null {
  if (reportPath === null || !existsSync(reportPath)) {
    return null;
  }
  cpSync(dirname(reportPath), join(artifactsDir, REPORT_FOLDER), { recursive: true });
  return `${REPORT_FOLDER}/${basename(reportPath)}`;
}

function writeTestArtifacts({ artifactsDir, tests }: WriteTestArtifactsParams): void {
  const directory = join(artifactsDir, TESTS_FOLDER);
  mkdirSync(directory, { recursive: true });
  for (const test of tests) {
    writeFileSync(join(directory, `${test.name}.json`), `${JSON.stringify(test, null, 2)}\n`, "utf8");
  }
}

/** An artifact path is only offered as the report or replay when the manifest really carries it. */
function listedArtifactPath({ collection, path }: ListedArtifactPathParams): string | null {
  if (path === null) {
    return null;
  }
  return collection.files.some((file) => file.area === "artifact" && file.path === path) ? path : null;
}

async function uploadRun({
  client,
  cloudRunId,
  localRunId,
  runFolder,
  artifactsDir,
  limits,
  failedKeys,
}: UploadRunParams): Promise<UploadRunResult> {
  const collection = collectUploadFiles({ runFolder, artifactsDir, limits, failedKeys });
  if (collection.oversizedCount > 0 || collection.skippedCount > 0) {
    console.log(`Upload omitted ${collection.oversizedCount} oversized file(s) and ${collection.skippedCount} file(s) due to ${collection.skipReason ?? "no total limit"}; per-file limit ${limits.maxFileBytes} bytes`);
  }
  if (collection.files.length === 0) {
    return { kind: "failed", message: "upload failed: no files to upload" };
  }
  for (const receipt of collection.files) {
    const root = receipt.area === "run" ? runFolder : artifactsDir;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(readFileSync(join(root, ...receipt.path.split("/"))));
    } catch (error) {
      return { kind: "failed", message: `upload failed: could not read ${receipt.path}: ${messageOf(error)}` };
    }
    const result = await client.uploadFile({
      cloudRunId,
      area: receipt.area,
      localRunId: receipt.area === "run" ? localRunId : null,
      path: receipt.path,
      bytes,
    });
    if (result.kind === "over-quota") {
      return { kind: "failed", message: `upload failed: ${result.error.message}` };
    }
    if (result.kind === "failed") {
      return { kind: "failed", message: `upload failed: ${result.message}` };
    }
  }
  return { kind: "ok", collection };
}

/**
 * The tested comment. Healed steps are read from the run folder and listed only when there are any,
 * so a run without healing renders exactly as before.
 */
export function testedCommentModel({
  context,
  grant,
  analysis,
  problems,
  resolvedSinceLastRun,
  aiNote,
  urls,
  runFolder,
}: TestedModelParams): TestedCommentModel {
  const healed = healedChecks({ runFolder });
  return {
    status: "tested",
    commitSha: context.headSha,
    trigger: context.trigger,
    usage: grant.usage,
    customerTypesTested: analysis.profileIds.length,
    checks: analysis.checkCount,
    problemCount: problems.length,
    testedProfiles: analysis.profileIds,
    droppedProfiles: grant.droppedProfiles,
    problems: [...problems],
    resolvedSinceLastRun: [...resolvedSinceLastRun],
    ...(healed.length === 0 ? {} : { healed }),
    aiNote,
    dashboardUrl: urls.dashboardUrl,
    replayUrl: urls.replayUrl,
    reportUrl: urls.reportUrl,
  };
}

/** The run's healed steps as comment entries; the renderer applies its own cap. */
function healedChecks({ runFolder }: { runFolder: string }): PrHealedCheck[] {
  return readHealedSteps({ runFolder }).map((step) => ({ scenarioKey: step.scenarioKey, target: step.target }));
}

function overQuotaCommentModel({ context, error }: { context: CiContext; error: OverQuotaError }): OverQuotaCommentModel {
  return {
    status: "over-quota",
    commitSha: context.headSha,
    trigger: context.trigger,
    usage: error.usage,
    quota: error.quota,
    message: error.message,
    upgradeUrl: error.usage.upgradeUrl,
  };
}

function failedOutcome({ context, usage, reason }: FailedOutcomeParams): CiTestOutcome {
  const cut = cutText({ value: reason, max: MAX_FAILURE_REASON_CHARS });
  const model: FailedCommentModel | null =
    usage === null
      ? null
      : {
          status: "failed",
          commitSha: context.headSha,
          trigger: context.trigger,
          usage,
          reason: cut.length === 0 ? "Sentra could not finish." : cut,
        };
  return { kind: "failed", model, reason: cut };
}

/** The app first, then the stack: the runner is still needed to close a run that is under way. */
async function stopEverything({
  app,
  stack,
  visionStop,
}: {
  app: StartedApp | null;
  stack: LocalStack | null;
  visionStop: (() => Promise<void>) | null;
}): Promise<void> {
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

// ---------------------------------------------------------------------------
// Environment and posting
// ---------------------------------------------------------------------------

function readPullRequestEvent({ env }: { env: NodeJS.ProcessEnv }): ReadPullRequestEventResult {
  const path = env.GITHUB_EVENT_PATH;
  if (path === undefined || path === "") {
    return { kind: "failed", message: "GITHUB_EVENT_PATH is not set" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return { kind: "failed", message: `GITHUB_EVENT_PATH: ${messageOf(error)}` };
  }
  const parsed = PullRequestEventSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const issuePath = issue?.path.join(".") || ROOT_ISSUE_PATH;
    return { kind: "failed", message: `GITHUB_EVENT_PATH: ${issuePath} ${issue?.message ?? "invalid event"}` };
  }
  return {
    kind: "ok",
    event: {
      prNumber: parsed.data.pull_request.number,
      headSha: parsed.data.pull_request.head.sha,
    },
  };
}

/**
 * The local-check identity. `CloudClient` prints the one warning line when it is used; the value
 * is never logged, and a malformed value stops the run before anything starts.
 */
function readDevIdentity({ env }: DevIdentityParams): DevIdentityResult {
  const raw = env.SENTRA_DEV_IDENTITY;
  if (raw === undefined || raw === "") {
    return { kind: "ok", identity: null };
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { kind: "failed", message: "SENTRA_DEV_IDENTITY is not valid JSON" };
  }
  const parsed = GithubIdentitySchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const issuePath = issue?.path.join(".") || ROOT_ISSUE_PATH;
    return { kind: "failed", message: `SENTRA_DEV_IDENTITY: ${issuePath} ${issue?.message ?? "invalid identity"}` };
  }
  return { kind: "ok", identity: parsed.data };
}

/** One summary comment per PR: the client updates the marked comment or creates the first one. */
async function postSummary({ github, prNumber, model, dryRun }: PostSummaryParams): Promise<boolean> {
  const body = renderSummaryComment({ model });
  if (dryRun) {
    console.log(COMMENT_MARKER_LINE);
    console.log(body);
    console.log(COMMENT_MARKER_LINE);
    return true;
  }
  const result = await github.upsertSummaryComment({ prNumber, body });
  if (!result.ok) {
    console.error(`Comment failed: ${result.message}`);
    return false;
  }
  console.log(`Comment updated: ${result.value.url}`);
  return true;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cutText({ value, max }: { value: string; max: number }): string {
  return value.length > max ? value.slice(0, max) : value;
}
