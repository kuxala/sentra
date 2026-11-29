import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as z from "zod";
import { CoverageSummarySchema, GithubIdentitySchema, HandTestFileSchema, PrCommentModelSchema } from "@sentra/contracts";
import type {
  BuiltInProfileId,
  CliConfig,
  CommentCommand,
  CommentReplyModel,
  CoverageSummary,
  FindingRow,
  GithubIdentity,
  HandStep,
  HandTestFile,
  LatestRun,
  OverQuotaError,
  PrCommentModel,
  PrProblem,
  RunGrant,
  RunStartKind,
  RunStartRequest,
  UsageSummary,
} from "@sentra/contracts";
import type { ModelProvider } from "@sentra/model-provider";
import { CloudClient } from "../cloud/cloud-client";
import { CloudModelProvider } from "../cloud/cloud-model-provider";
import { createOidcTokenSource } from "../cloud/oidc-token";
import { GithubClient } from "../github/github-client";
import { renderReplyComment } from "../github/pr-comment-render";
import { interpretCommand, parseCommandText } from "../qa/interpret-command";
import type { AvailableTest } from "../qa/interpret-command";
import { explainProblem } from "../qa/summarize";
import { PACKAGE_VERSION } from "../version";
import { runCiTests } from "./ci-run";
import type { CiContext, CiScope } from "./ci-run";
import { findRepoRoot, loadRepoTests, readCliConfig } from "./local-run";

/**
 * `@sentra` commands in PR comments.
 *
 * `runGate` runs before checkout and decides whether the comment may run anything. It only reads
 * the `issue_comment` event and the pull request metadata, so no repository code runs before the
 * checks; the eyes reaction is added after all of them and the workflow gets the commit to check
 * out through `GITHUB_OUTPUT`.
 *
 * `runComment` answers one accepted comment: a test result, an explanation, coverage or help. The
 * deterministic command parser decides first; the model is only a fallback that maps flow words to
 * existing test names. Comment text is untrusted data: it never reaches a shell, a path or a URL,
 * and it is never printed beyond the quoted command line of a reply.
 */

const OIDC_AUDIENCE = "sentra-cloud";
const REQUESTED_SLOTS = 4;
const MAX_COMMAND_TEXT_CHARS = 300;
const REPLY_MARKER_LINE = "--- reply ---";
const DRY_RUN_WARNING =
  "[sentra] SENTRA_DRY_RUN_COMMENTS is set: comment bodies are printed, GitHub is not called";
const GATE_EVENT_MESSAGE = "gate handles issue_comment events; use ci for pull requests";
const COMMENT_EVENT_MESSAGE = "comment commands handle issue_comment events; use ci for pull requests";
const NEEDS_GIT_MESSAGE = "Sentra needs a git repository. Run git init first.";
const HEAD_MESSAGE = "Sentra could not read the checked-out commit";
const ROOT_ISSUE_PATH = "(root)";
const PR_COMMENT_ARTIFACT = "pr-comment.json";
const COVERAGE_ARTIFACT = "coverage.json";
const TESTS_ARTIFACT_FOLDER = "tests";
const SENTRA_FOLDER = ".sentra";
const CLOUD_FOLDER = "cloud";
const MODEL_CALL_LOG = "model-calls.jsonl";
/** A test artifact name is data from a past run: it may only be a plain file name. */
const SAFE_ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The workflows and the command parser use the same token rule: `@sentra` as a word. */
const SENTRA_TOKEN = /(^|[^A-Za-z0-9_])@sentra(?![A-Za-z0-9_])/i;
const ALLOWED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

export interface RunGateParams {
  env: NodeJS.ProcessEnv;
}

export interface RunCommentParams {
  cwd: string;
  cloudUrl: string;
  /** Folder holding the built `dashboard/` bundle, used by comment-triggered test runs. */
  assetsDir: string;
}

// ---------------------------------------------------------------------------
// The `issue_comment` event
// ---------------------------------------------------------------------------

interface IssueCommentEvent {
  prNumber: number;
  commentId: number;
  body: string;
  authorLogin: string;
  authorType: string;
  authorAssociation: string | null;
  onPullRequest: boolean;
  /** Local-check only: the PR data a dry run uses instead of calling GitHub. */
  stub: PullRequestStub | null;
}

interface PullRequestStub {
  headSha: string;
  headRepo: string;
  baseRepo: string;
}

type ReadEventResult = { kind: "ok"; event: IssueCommentEvent } | { kind: "failed"; message: string };

interface ReadEventParams {
  env: NodeJS.ProcessEnv;
}

const RepositoryFullNameSchema = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);

const PullRequestStubSchema = z.object({
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
  headRepo: RepositoryFullNameSchema,
  baseRepo: RepositoryFullNameSchema,
});

/** The fields of the `issue_comment` payload this command uses; everything else is ignored. */
const IssueCommentEventSchema = z.object({
  issue: z.object({
    number: z.number().int().positive(),
    /** Present (an object) on pull requests, absent on issues. */
    pull_request: z.unknown().optional(),
  }),
  comment: z.object({
    id: z.number().int().positive(),
    body: z.string().nullable(),
    user: z.object({ login: z.string().min(1), type: z.string() }).nullable(),
    author_association: z.string().optional(),
  }),
  /** GitHub also sends the association at the payload root. */
  author_association: z.string().optional(),
  pull_request_stub: PullRequestStubSchema.optional(),
});

// ---------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------

/** The two fields every reply carries: the quoted command line and its author. */
interface ReplyContext {
  author: string;
  commandText: string;
}

interface PostReplyParams {
  github: GithubClient;
  prNumber: number;
  model: CommentReplyModel;
  /** Null for replies whose body already prints usage, and for gate replies before any cloud call. */
  usage: UsageSummary | null;
  dryRun: boolean;
}

interface OverQuotaReplyParams {
  error: OverQuotaError;
  context: CiContext;
  reply: ReplyContext;
  dryRun: boolean;
}

// ---------------------------------------------------------------------------
// GitHub and cloud setup
// ---------------------------------------------------------------------------

interface GithubClientParams {
  env: NodeJS.ProcessEnv;
  dryRun: boolean;
}

type GithubClientSetup = { kind: "ok"; client: GithubClient } | { kind: "failed"; message: string };

interface CloudClientParams {
  env: NodeJS.ProcessEnv;
  cloudUrl: string;
}

type CloudClientSetup = { kind: "ok"; client: CloudClient } | { kind: "failed"; message: string };

interface DevIdentityParams {
  env: NodeJS.ProcessEnv;
}

type DevIdentityResult = { kind: "ok"; identity: GithubIdentity | null } | { kind: "failed"; message: string };

/** A failed cloud call, without the token or any response body. */
type CloudFailureResult =
  | { kind: "failed"; message: string }
  | { kind: "over-quota"; error: OverQuotaError };

// ---------------------------------------------------------------------------
// Reply-run and test-command helpers
// ---------------------------------------------------------------------------

interface RunStartRequestParams {
  context: CiContext;
  config: CliConfig;
  kind: RunStartKind;
  profiles: readonly BuiltInProfileId[];
}

interface StartReplyGrantParams {
  client: CloudClient;
  context: CiContext;
  config: CliConfig;
  reply: ReplyContext;
  dryRun: boolean;
}

type StartReplyGrantResult =
  | { kind: "granted"; grant: RunGrant }
  | { kind: "answered"; exitCode: number };

interface MapWithAiParams {
  client: CloudClient;
  context: CiContext;
  config: CliConfig;
  body: string;
  availableTests: AvailableTest[];
  profiles: BuiltInProfileId[];
  reply: ReplyContext;
  dryRun: boolean;
}

type MapWithAiResult =
  | { kind: "command"; command: CommentCommand }
  | { kind: "answered"; exitCode: number };

interface RunTestReplyParams {
  context: CiContext;
  scope: CiScope;
  cloudUrl: string;
  assetsDir: string;
  reply: ReplyContext;
  dryRun: boolean;
}

interface ReplyTestResultParams {
  context: CiContext;
  model: PrCommentModel;
  reply: ReplyContext;
  dryRun: boolean;
}

interface RunExplainReplyParams {
  client: CloudClient;
  context: CiContext;
  config: CliConfig;
  problemRef: string;
  reply: ReplyContext;
  dryRun: boolean;
}

interface RunCoverageReplyParams {
  client: CloudClient;
  context: CiContext;
  config: CliConfig;
  reply: ReplyContext;
  dryRun: boolean;
}

interface CloudProviderParams {
  client: CloudClient;
  grant: RunGrant;
  repoRoot: string;
}

interface LatestRunParams {
  client: CloudClient;
  latest: LatestRun;
}

interface LatestTestsParams extends LatestRunParams {
  problems: readonly PrProblem[];
}

interface WriteGateOutputParams {
  path: string;
  run: boolean;
  headSha: string;
  reason: string;
}

interface PullRequestData {
  headSha: string;
  headRepo: string;
  baseRepo: string;
}

interface LookupPullRequestParams {
  event: IssueCommentEvent;
  github: GithubClient;
  dryRun: boolean;
}

type LookupPullRequestResult =
  | { kind: "ok"; pullRequest: PullRequestData }
  | { kind: "failed"; message: string };

interface TestNameCandidatesParams {
  keys: readonly string[];
}

interface ClientParams {
  client: CloudClient;
}

interface EventParams {
  event: IssueCommentEvent;
}

interface BodyParams {
  body: string;
}

interface CwdParams {
  cwd: string;
}

interface TestsParams {
  tests: readonly HandTestFile[];
}

interface StepParams {
  step: HandStep;
}

interface CloudFailureParams {
  result: CloudFailureResult;
}

interface OverQuotaCommentParams {
  context: CiContext;
  error: OverQuotaError;
}

interface RequestedProfilesParams {
  config: CliConfig;
  requested: readonly BuiltInProfileId[];
}

// ---------------------------------------------------------------------------
// `gate`: before checkout, before any repository code
// ---------------------------------------------------------------------------

/**
 * The `issue_comment` gate. It decides whether the workflow may check out and run anything:
 * the comment must be on a pull request, from a person (not a bot), contain `@sentra`, come from
 * an owner, member or collaborator, and the pull request must not come from a fork. Only then is
 * the eyes reaction added and `run=true` written with the head commit.
 *
 * The function never reads the repository and never spawns a process. A failed GitHub call, a
 * missing Actions environment variable or an unreadable event is the only non-zero exit.
 */
export async function runGate({ env }: RunGateParams): Promise<number> {
  if (env.GITHUB_EVENT_NAME !== "issue_comment") {
    console.error(GATE_EVENT_MESSAGE);
    return 2;
  }

  const eventResult = readIssueCommentEvent({ env });
  if (eventResult.kind === "failed") {
    console.error(eventResult.message);
    return 2;
  }
  const event = eventResult.event;

  const outputPath = env.GITHUB_OUTPUT ?? "";
  if (outputPath === "") {
    console.error("GITHUB_OUTPUT is not set");
    return 2;
  }

  const dryRun = env.SENTRA_DRY_RUN_COMMENTS === "1";
  if (dryRun) {
    console.log(DRY_RUN_WARNING);
  }
  const githubSetup = createGithubClient({ env, dryRun });
  if (githubSetup.kind === "failed") {
    console.error(githubSetup.message);
    return 2;
  }
  const github = githubSetup.client;
  const reply = replyContextFor({ event });

  if (!event.onPullRequest) {
    writeGateOutputs({ path: outputPath, run: false, headSha: "", reason: "not a pull request" });
    return 0;
  }
  if (event.authorType === "Bot") {
    writeGateOutputs({ path: outputPath, run: false, headSha: "", reason: "comment from a bot" });
    return 0;
  }
  if (!SENTRA_TOKEN.test(event.body)) {
    writeGateOutputs({ path: outputPath, run: false, headSha: "", reason: "no @sentra mention" });
    return 0;
  }
  if (event.authorAssociation === null || !ALLOWED_ASSOCIATIONS.has(event.authorAssociation)) {
    writeGateOutputs({ path: outputPath, run: false, headSha: "", reason: "not a collaborator" });
    return replyAndExit({
      github,
      prNumber: event.prNumber,
      model: { kind: "not-allowed", ...reply },
      usage: null,
      dryRun,
    });
  }

  const lookup = await lookupPullRequest({ event, github, dryRun });
  if (lookup.kind === "failed") {
    console.error(lookup.message);
    return 2;
  }
  const pullRequest = lookup.pullRequest;
  if (pullRequest.headRepo.toLowerCase() !== pullRequest.baseRepo.toLowerCase()) {
    writeGateOutputs({ path: outputPath, run: false, headSha: "", reason: "pull request from a fork" });
    return replyAndExit({
      github,
      prNumber: event.prNumber,
      model: { kind: "fork-skipped", ...reply },
      usage: null,
      dryRun,
    });
  }

  if (dryRun) {
    console.log("Eyes reaction skipped (dry run)");
  } else {
    const reaction = await github.addReaction({ commentId: event.commentId, content: "eyes" });
    if (!reaction.ok) {
      console.error(`Eyes reaction failed: ${reaction.message}`);
      return 2;
    }
  }
  writeGateOutputs({ path: outputPath, run: true, headSha: pullRequest.headSha, reason: "ok" });
  console.log(`Gate: run=true for ${pullRequest.headSha}`);
  return 0;
}

// ---------------------------------------------------------------------------
// `ci` on an `issue_comment` event
// ---------------------------------------------------------------------------

/**
 * Answers one accepted `@sentra` comment. The gate has already checked the author, the mention
 * and the fork; this function runs the command and posts one new reply comment.
 *
 * Exit codes: 0 when the command was answered (including problems found, over quota and a run
 * failure that the reply can report), 2 when Sentra could not start the work or post the reply.
 */
export async function runComment({ cwd, cloudUrl, assetsDir }: RunCommentParams): Promise<number> {
  const env = process.env;
  if (env.GITHUB_EVENT_NAME !== "issue_comment") {
    console.error(COMMENT_EVENT_MESSAGE);
    return 2;
  }

  const eventResult = readIssueCommentEvent({ env });
  if (eventResult.kind === "failed") {
    console.error(eventResult.message);
    return 2;
  }
  const event = eventResult.event;

  const dryRun = env.SENTRA_DRY_RUN_COMMENTS === "1";
  if (dryRun) {
    console.log(DRY_RUN_WARNING);
  }

  const runId = env.GITHUB_RUN_ID ?? "";
  const runAttempt = env.GITHUB_RUN_ATTEMPT ?? "";
  if (runId === "" || runAttempt === "") {
    console.error("GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT must be set");
    return 2;
  }

  const githubSetup = createGithubClient({ env, dryRun });
  if (githubSetup.kind === "failed") {
    console.error(githubSetup.message);
    return 2;
  }
  const github = githubSetup.client;

  const repoRoot = findRepoRoot({ cwd });
  if (repoRoot === null) {
    console.error(NEEDS_GIT_MESSAGE);
    return 2;
  }
  const headSha = readHeadSha({ cwd });
  if (headSha === null) {
    console.error(HEAD_MESSAGE);
    return 2;
  }

  const configResult = readCliConfig({ repoPath: repoRoot });
  if (configResult.kind === "failed") {
    console.error(configResult.message);
    return 2;
  }
  const config = configResult.config;

  const loaded = loadRepoTests({ repoPath: repoRoot, testsDir: config.testsDir, profiles: config.profiles });
  if (loaded.kind === "failed") {
    console.error(loaded.message);
    return 2;
  }
  const availableTests = availableTestsOf({ tests: loaded.tests });

  const cloudSetup = createCloudClient({ env, cloudUrl });
  if (cloudSetup.kind === "failed") {
    console.error(cloudSetup.message);
    return 2;
  }
  const client = cloudSetup.client;

  const context: CiContext = {
    repoRoot,
    prNumber: event.prNumber,
    headSha,
    trigger: "comment",
    idempotencyKey: `${runId}-${runAttempt}-comment-${event.commentId}`,
    github,
  };
  const reply = replyContextFor({ event });

  const parsed = parseCommandText({ body: event.body });
  let command = await interpretCommand({ body: event.body, availableTests, provider: null });
  // A scoped command whose words match no test: the AI fallback needs the run's grant first,
  // so the run starts (and counts) before the mapping step. `runCiTests` reuses that grant.
  if (command.kind === "help" && parsed.command?.kind === "test-scoped" && parsed.freeWords.length > 0) {
    const mapped = await mapWithAi({
      client,
      context,
      config,
      body: event.body,
      availableTests,
      profiles: requestedProfilesFor({ config, requested: parsed.command.profiles }),
      reply,
      dryRun,
    });
    if (mapped.kind === "answered") {
      return mapped.exitCode;
    }
    command = mapped.command;
  }
  console.log(`command: ${command.kind}`);

  switch (command.kind) {
    case "help": {
      const usage = await readUsage({ client });
      return replyAndExit({
        github,
        prNumber: event.prNumber,
        model: { kind: "help", reason: command.reason, ...reply },
        usage,
        dryRun,
      });
    }
    case "explain":
      return runExplainReply({ client, context, config, problemRef: command.problemRef, reply, dryRun });
    case "coverage":
      return runCoverageReply({ client, context, config, reply, dryRun });
    case "test":
      return runTestReply({ context, scope: { kind: "full" }, cloudUrl, assetsDir, reply, dryRun });
    case "test-scoped":
      return runTestReply({
        context,
        scope: { kind: "scoped", testNames: [...command.testNames], profiles: [...command.profiles] },
        cloudUrl,
        assetsDir,
        reply,
        dryRun,
      });
    case "retest":
      return runTestReply({ context, scope: { kind: "retest" }, cloudUrl, assetsDir, reply, dryRun });
  }
}

// ---------------------------------------------------------------------------
// Command answers
// ---------------------------------------------------------------------------

/** `@sentra test`, `@sentra test <flow>` and `@sentra retest`: the P23 run, answered as a reply. */
async function runTestReply({
  context,
  scope,
  cloudUrl,
  assetsDir,
  reply,
  dryRun,
}: RunTestReplyParams): Promise<number> {
  const outcome = await runCiTests({ context, scope, cloudUrl, assetsDir });
  switch (outcome.kind) {
    case "skipped":
      console.log(`Sentra skipped: ${outcome.reason}`);
      return 0;
    case "over-quota":
      return replyTestResult({ context, model: outcome.model, reply, dryRun });
    case "tested":
      return replyTestResult({ context, model: outcome.model, reply, dryRun });
    case "failed": {
      console.error(`Sentra failed: ${outcome.reason}`);
      if (outcome.model === null) {
        return 2;
      }
      return replyTestResult({ context, model: outcome.model, reply, dryRun });
    }
  }
}

/**
 * The nested summary already prints its usage line, so no extra usage argument is passed: one
 * usage line per reply.
 */
async function replyTestResult({ context, model, reply, dryRun }: ReplyTestResultParams): Promise<number> {
  return replyAndExit({
    github: context.github,
    prNumber: context.prNumber,
    model: { kind: "test-result", ...reply, result: model },
    usage: null,
    dryRun,
  });
}

/** `@sentra explain <problem>`: a reply run is read-only and not counted, the explanation comes from the latest run. */
async function runExplainReply({
  client,
  context,
  config,
  problemRef,
  reply,
  dryRun,
}: RunExplainReplyParams): Promise<number> {
  const started = await startReplyGrant({ client, context, config, reply, dryRun });
  if (started.kind === "answered") {
    return started.exitCode;
  }
  const grant = started.grant;

  const latestResult = await client.latestRun({ prNumber: context.prNumber });
  if (latestResult.kind !== "ok") {
    console.error(`Sentra could not read the latest run: ${cloudFailureMessage({ result: latestResult })}`);
    return 2;
  }
  if (latestResult.data === null) {
    return replyAndExit({
      github: context.github,
      prNumber: context.prNumber,
      model: { kind: "no-previous-run", ...reply },
      usage: grant.usage,
      dryRun,
    });
  }
  const latest = latestResult.data;

  const problems = await readLatestProblems({ client, latest });
  const tests = await readLatestTests({ client, latest, problems });
  const findings = await readLatestFindings({ client, latest });
  const provider = createCloudProvider({ client, grant, repoRoot: context.repoRoot });
  const explained = await explainProblem({ problemRef, problems, tests, findings, provider });

  if (explained.kind === "not-found") {
    return replyAndExit({
      github: context.github,
      prNumber: context.prNumber,
      model: { kind: "help", reason: `no problem matches '${problemRef}'`, ...reply },
      usage: grant.usage,
      dryRun,
    });
  }
  if (explained.kind === "ambiguous") {
    const listed = explained.candidates.map((problem) => `\`${problem.scenarioKey}\``).join(", ");
    return replyAndExit({
      github: context.github,
      prNumber: context.prNumber,
      model: {
        kind: "help",
        reason: `'${problemRef}' matches several problems (${listed}); use the number or the full key`,
        ...reply,
      },
      usage: grant.usage,
      dryRun,
    });
  }
  return replyAndExit({
    github: context.github,
    prNumber: context.prNumber,
    model: {
      kind: "explanation",
      explanation: explained.explanation,
      reproSteps: explained.reproSteps,
      dashboardUrl: latest.dashboardUrl,
      ...reply,
    },
    usage: grant.usage,
    dryRun,
  });
}

/** `@sentra what did you test?`: coverage of the latest run, answered as a reply. */
async function runCoverageReply({ client, context, config, reply, dryRun }: RunCoverageReplyParams): Promise<number> {
  const started = await startReplyGrant({ client, context, config, reply, dryRun });
  if (started.kind === "answered") {
    return started.exitCode;
  }
  const grant = started.grant;

  const latestResult = await client.latestRun({ prNumber: context.prNumber });
  if (latestResult.kind !== "ok") {
    console.error(`Sentra could not read the latest run: ${cloudFailureMessage({ result: latestResult })}`);
    return 2;
  }
  if (latestResult.data === null) {
    return replyAndExit({
      github: context.github,
      prNumber: context.prNumber,
      model: { kind: "no-previous-run", ...reply },
      usage: grant.usage,
      dryRun,
    });
  }
  const latest = latestResult.data;

  const coverage = await readLatestCoverage({ client, latest });
  if (coverage === null) {
    return replyAndExit({
      github: context.github,
      prNumber: context.prNumber,
      model: { kind: "no-previous-run", ...reply },
      usage: grant.usage,
      dryRun,
    });
  }
  return replyAndExit({
    github: context.github,
    prNumber: context.prNumber,
    model: { kind: "coverage", coverage, dashboardUrl: latest.dashboardUrl, ...reply },
    usage: grant.usage,
    dryRun,
  });
}

/**
 * The AI fallback of the scoped command: start the run (it counts), then let the model map the
 * free words to existing test names when the grant allows AI. The provider can only pick names.
 */
async function mapWithAi({
  client,
  context,
  config,
  body,
  availableTests,
  profiles,
  reply,
  dryRun,
}: MapWithAiParams): Promise<MapWithAiResult> {
  const started = await client.startRun({
    request: runStartRequest({ context, config, kind: "test", profiles }),
  });
  if (started.kind === "over-quota") {
    return { kind: "answered", exitCode: await replyOverQuota({ error: started.error, context, reply, dryRun }) };
  }
  if (started.kind === "failed") {
    if (started.code === "oidc_unavailable") {
      console.log(`Sentra skipped: ${started.message}`);
      return { kind: "answered", exitCode: 0 };
    }
    console.error(`Sentra could not start the run: ${started.message}`);
    return { kind: "answered", exitCode: 2 };
  }

  const provider = createCloudProvider({ client, grant: started.data, repoRoot: context.repoRoot });
  console.log(provider === null ? "AI mapping: off" : "AI mapping: on");
  const command = await interpretCommand({ body, availableTests, provider });
  return { kind: "command", command };
}

/** The reply run of `explain` and `coverage`: read-only, never counted against the run quota. */
async function startReplyGrant({
  client,
  context,
  config,
  reply,
  dryRun,
}: StartReplyGrantParams): Promise<StartReplyGrantResult> {
  const started = await client.startRun({
    request: runStartRequest({ context, config, kind: "reply", profiles: config.profiles }),
  });
  if (started.kind === "over-quota") {
    return { kind: "answered", exitCode: await replyOverQuota({ error: started.error, context, reply, dryRun }) };
  }
  if (started.kind === "failed") {
    console.error(`Sentra could not start the reply run: ${started.message}`);
    return { kind: "answered", exitCode: 2 };
  }
  return { kind: "granted", grant: started.data };
}

async function replyOverQuota({ error, context, reply, dryRun }: OverQuotaReplyParams): Promise<number> {
  return replyAndExit({
    github: context.github,
    prNumber: context.prNumber,
    model: { kind: "test-result", ...reply, result: overQuotaCommentModel({ context, error }) },
    usage: null,
    dryRun,
  });
}

// ---------------------------------------------------------------------------
// Artifacts of the latest run
// ---------------------------------------------------------------------------

async function readLatestProblems({ client, latest }: LatestRunParams): Promise<PrProblem[]> {
  const result = await client.fetchArtifactJson({
    cloudRunId: latest.cloudRunId,
    path: PR_COMMENT_ARTIFACT,
    schema: PrCommentModelSchema,
  });
  if (result.kind !== "ok") {
    console.error(`Sentra could not read the previous problems: ${cloudFailureMessage({ result })}`);
    return [];
  }
  return result.data.status === "tested" ? [...result.data.problems] : [];
}

/**
 * The tests of the latest run, fetched by artifact name. The artifact name is the execution key
 * without its profile suffix (`FN-CPN-DB` is `FN-CPN.json`), so the candidates are the key and its
 * leading dash-segments; nothing outside a plain file name is ever requested.
 */
async function readLatestTests({ client, latest, problems }: LatestTestsParams): Promise<HandTestFile[]> {
  const byName = new Map<string, HandTestFile>();
  for (const name of testNameCandidates({ keys: problems.map((problem) => problem.scenarioKey) })) {
    const result = await client.fetchArtifactJson({
      cloudRunId: latest.cloudRunId,
      path: `${TESTS_ARTIFACT_FOLDER}/${name}.json`,
      schema: HandTestFileSchema,
    });
    if (result.kind === "ok") {
      byName.set(result.data.name, result.data);
    }
  }
  return [...byName.values()];
}

async function readLatestFindings({ client, latest }: LatestRunParams): Promise<FindingRow[]> {
  const result = await client.fetchRunDetail({ cloudRunId: latest.cloudRunId, localRunId: latest.localRunId });
  if (result.kind !== "ok") {
    console.error(`Sentra could not read the previous run: ${cloudFailureMessage({ result })}`);
    return [];
  }
  const findings = result.data.findings;
  return [...findings.functional, ...findings.chaos, ...findings.visual];
}

async function readLatestCoverage({ client, latest }: LatestRunParams): Promise<CoverageSummary | null> {
  const result = await client.fetchArtifactJson({
    cloudRunId: latest.cloudRunId,
    path: COVERAGE_ARTIFACT,
    schema: CoverageSummarySchema,
  });
  if (result.kind !== "ok") {
    console.error(`Sentra could not read coverage: ${cloudFailureMessage({ result })}`);
    return null;
  }
  return result.data;
}

function testNameCandidates({ keys }: TestNameCandidatesParams): string[] {
  const names = new Set<string>();
  for (const key of keys) {
    let candidate = key;
    while (candidate.length > 0) {
      if (SAFE_ARTIFACT_NAME.test(candidate) && !candidate.includes("..")) {
        names.add(candidate);
      }
      const dash = candidate.lastIndexOf("-");
      if (dash <= 0) {
        break;
      }
      candidate = candidate.slice(0, dash);
    }
  }
  return [...names];
}

// ---------------------------------------------------------------------------
// Posting and cloud helpers
// ---------------------------------------------------------------------------

/** A reply is a new PR comment, never an update of the summary comment. */
async function postReply({ github, prNumber, model, usage, dryRun }: PostReplyParams): Promise<boolean> {
  const body = renderReplyComment({ model, usage });
  if (dryRun) {
    console.log(REPLY_MARKER_LINE);
    console.log(body);
    console.log(REPLY_MARKER_LINE);
    return true;
  }
  const result = await github.createComment({ prNumber, body });
  if (!result.ok) {
    console.error(`Reply failed: ${result.message}`);
    return false;
  }
  console.log(`Reply posted: ${result.value.url}`);
  return true;
}

async function replyAndExit({ github, prNumber, model, usage, dryRun }: PostReplyParams): Promise<number> {
  return (await postReply({ github, prNumber, model, usage, dryRun })) ? 0 : 2;
}

async function readUsage({ client }: ClientParams): Promise<UsageSummary | null> {
  const result = await client.usage();
  if (result.kind !== "ok") {
    console.error(`Usage unavailable: ${cloudFailureMessage({ result })}`);
    return null;
  }
  return result.data;
}

function createCloudProvider({ client, grant, repoRoot }: CloudProviderParams): ModelProvider | null {
  if (!grant.ai.allowed) {
    return null;
  }
  return new CloudModelProvider({
    client,
    cloudRunId: grant.cloudRunId,
    callLog: join(repoRoot, SENTRA_FOLDER, CLOUD_FOLDER, grant.cloudRunId, MODEL_CALL_LOG),
  });
}

function runStartRequest({ context, config, kind, profiles }: RunStartRequestParams): RunStartRequest {
  return {
    idempotencyKey: context.idempotencyKey,
    kind,
    trigger: context.trigger,
    headSha: context.headSha,
    prNumber: context.prNumber,
    requestedProfiles: [...profiles],
    requestedSlots: REQUESTED_SLOTS,
    wantsAi: config.ai.mode === "auto",
    cliVersion: PACKAGE_VERSION,
  };
}

/** The same intersection as P23: an empty result keeps the configured customer types. */
function requestedProfilesFor({ config, requested }: RequestedProfilesParams): BuiltInProfileId[] {
  if (requested.length === 0) {
    return [...config.profiles];
  }
  const wanted = new Set(requested);
  const narrowed = config.profiles.filter((profile) => wanted.has(profile));
  return narrowed.length > 0 ? narrowed : [...config.profiles];
}

function overQuotaCommentModel({ context, error }: OverQuotaCommentParams): PrCommentModel {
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

function cloudFailureMessage({ result }: CloudFailureParams): string {
  return result.kind === "over-quota" ? result.error.message : result.message;
}

// ---------------------------------------------------------------------------
// Event, environment and small helpers
// ---------------------------------------------------------------------------

function readIssueCommentEvent({ env }: ReadEventParams): ReadEventResult {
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
  const parsed = IssueCommentEventSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const issuePath = issue?.path.join(".") || ROOT_ISSUE_PATH;
    return { kind: "failed", message: `GITHUB_EVENT_PATH: ${issuePath} ${issue?.message ?? "invalid event"}` };
  }
  const data = parsed.data;
  return {
    kind: "ok",
    event: {
      prNumber: data.issue.number,
      commentId: data.comment.id,
      body: data.comment.body ?? "",
      authorLogin: data.comment.user?.login ?? "unknown",
      authorType: data.comment.user?.type ?? "",
      authorAssociation: data.comment.author_association ?? data.author_association ?? null,
      // The pull request marker is data: only a non-null object counts as a pull request.
      onPullRequest: typeof data.issue.pull_request === "object" && data.issue.pull_request !== null,
      stub: data.pull_request_stub ?? null,
    },
  };
}

function createGithubClient({ env, dryRun }: GithubClientParams): GithubClientSetup {
  const repository = env.GITHUB_REPOSITORY ?? "";
  if (!dryRun) {
    if (repository === "") {
      return { kind: "failed", message: "GITHUB_REPOSITORY is not set" };
    }
    if ((env.GITHUB_TOKEN ?? "") === "") {
      return { kind: "failed", message: "GITHUB_TOKEN is not set" };
    }
  }
  try {
    return {
      kind: "ok",
      client: new GithubClient({
        // A dry run never sends a request, so no token is needed.
        token: dryRun ? "dry-run" : (env.GITHUB_TOKEN ?? ""),
        repository: repository === "" ? "sentra/dry-run" : repository,
        apiUrl: env.GITHUB_API_URL,
      }),
    };
  } catch (error) {
    return { kind: "failed", message: messageOf(error) };
  }
}

/** Mirrors the P23 setup: the dev identity replaces OIDC and is never logged. */
function createCloudClient({ env, cloudUrl }: CloudClientParams): CloudClientSetup {
  const identity = readDevIdentity({ env });
  if (identity.kind === "failed") {
    return { kind: "failed", message: identity.message };
  }
  const tokens = createOidcTokenSource({ audience: OIDC_AUDIENCE, env });
  return { kind: "ok", client: new CloudClient({ baseUrl: cloudUrl, tokens, devIdentity: identity.identity }) };
}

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

async function lookupPullRequest({
  event,
  github,
  dryRun,
}: LookupPullRequestParams): Promise<LookupPullRequestResult> {
  if (dryRun) {
    if (event.stub === null) {
      return {
        kind: "failed",
        message: "SENTRA_DRY_RUN_COMMENTS is set but the event has no pull_request_stub",
      };
    }
    return {
      kind: "ok",
      pullRequest: { headSha: event.stub.headSha, headRepo: event.stub.headRepo, baseRepo: event.stub.baseRepo },
    };
  }
  const result = await github.getPullRequest({ prNumber: event.prNumber });
  if (!result.ok) {
    return { kind: "failed", message: `GitHub pull request lookup failed: ${result.message}` };
  }
  return {
    kind: "ok",
    pullRequest: {
      headSha: result.value.headSha,
      headRepo: result.value.headRepoFullName,
      baseRepo: result.value.baseRepoFullName,
    },
  };
}

function replyContextFor({ event }: EventParams): ReplyContext {
  return { author: event.authorLogin, commandText: commandLineOf({ body: event.body }) };
}

/** The line with `@sentra`, cut to the contract limit. The rest of the comment is not the command. */
function commandLineOf({ body }: BodyParams): string {
  const line = body.split(/\r?\n/).find((candidate) => SENTRA_TOKEN.test(candidate)) ?? body;
  const trimmed = line.trim();
  const value = trimmed.length > 0 ? trimmed : body.trim();
  return value.length > MAX_COMMAND_TEXT_CHARS ? value.slice(0, MAX_COMMAND_TEXT_CHARS) : value;
}

function readHeadSha({ cwd }: CwdParams): string | null {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const sha = result.status === 0 ? result.stdout.trim() : "";
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

function availableTestsOf({ tests }: TestsParams): AvailableTest[] {
  return tests.map((test) => ({
    name: test.name,
    texts: test.steps.flatMap((step) => stepTexts({ step })),
  }));
}

function stepTexts({ step }: StepParams): string[] {
  const texts: string[] = [];
  if ("open" in step) {
    texts.push(step.open);
  }
  if ("click" in step) {
    texts.push(step.click);
  }
  if ("clickText" in step) {
    texts.push(step.clickText);
  }
  if ("type" in step) {
    texts.push(step.type, step.text);
  }
  if ("press" in step) {
    texts.push(step.press);
  }
  if ("expect" in step && step.expect !== undefined) {
    texts.push(step.expect);
  }
  return texts;
}

/** `GITHUB_OUTPUT` line format: `name=value`, appended, one step per line. */
function writeGateOutputs({ path, run, headSha, reason }: WriteGateOutputParams): void {
  appendFileSync(path, `run=${run ? "true" : "false"}\nhead_sha=${headSha}\nreason=${reason}\n`, "utf8");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
