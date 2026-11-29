import * as z from "zod";
import type { BuiltInProfileId } from "./run.js";
import { BuiltInProfileIdSchema, HandTestFileSchema, RelativePathSchema, RepoRelativePathSchema, TargetModeSchema, TargetUrlSchema } from "./run.js";
import { QuotaKindSchema, UsageSummarySchema } from "./cloud.js";

/**
 * CLI contracts. Every shape that crosses a boundary in `apps/cli`: `sentra.config.json`,
 * app detection, the parsed `@sentra` comment command and the PR comment model.
 */

// ---------------------------------------------------------------------------
// Customer types
// ---------------------------------------------------------------------------

/** Plain names of the five built-in profiles, in contract order. */
export const CUSTOMER_TYPE_LABELS: Record<BuiltInProfileId, string> = {
  "desktop-baseline": "desktop shopper",
  "mobile-layout": "phone user",
  "slow-connection": "slow-connection user",
  "service-failure": "user during an outage",
  "impatient-user": "impatient user",
};

// ---------------------------------------------------------------------------
// `sentra.config.json`
// ---------------------------------------------------------------------------

export const AiModeSchema = z.enum(["auto", "off"]);
export type AiMode = z.infer<typeof AiModeSchema>;

const CliAiConfigSchema = z
  .object({
    mode: AiModeSchema.default("auto"),
    maxAuthoredTests: z.number().int().min(1).max(20).default(8),
    /** Local vision model: `auto` downloads it on first need, `off` never downloads or starts it. */
    localModel: z.enum(["auto", "off"]).default("auto"),
  })
  .default({ mode: "auto", maxAuthoredTests: 8, localModel: "auto" });

/** `sentra.config.json` at the repository root. Every field is optional; the defaults are the no-config behavior. */
export const CliConfigSchema = z.strictObject({
  appDir: RepoRelativePathSchema.default("."),
  /** Must carry `{port}` and no shell metacharacters, so the runner can start it safely. */
  startCommand: z
    .string()
    .min(1)
    .max(300)
    .refine((value) => value.includes("{port}") && !/[;&|<>$()`\r\n]/.test(value), {
      message: "startCommand needs {port} and no shell metacharacters",
    })
    .optional(),
  /** Already-running app URL; the CLI then starts nothing. */
  url: TargetUrlSchema.optional(),
  readyPath: RelativePathSchema.default("/"),
  startupTimeoutMs: z.number().int().min(5000).max(600000).default(120000),
  profiles: z
    .array(BuiltInProfileIdSchema)
    .min(1)
    .max(5)
    .refine((value) => new Set(value).size === value.length, { message: "profiles must be unique" })
    .default([
      "desktop-baseline",
      "mobile-layout",
      "slow-connection",
      "service-failure",
      "impatient-user",
    ]),
  testsDir: RepoRelativePathSchema.default("sentra-tests"),
  ai: CliAiConfigSchema,
  failOnProblems: z.boolean().default(false),
  cloudUrl: z.url().optional(),
});
export type CliConfig = z.infer<typeof CliConfigSchema>;

// ---------------------------------------------------------------------------
// App detection
// ---------------------------------------------------------------------------

export const PackageManagerSchema = z.enum(["npm", "pnpm", "yarn", "bun"]);
export type PackageManager = z.infer<typeof PackageManagerSchema>;

export const FrameworkSchema = z.enum(["vite", "next", "cra", "astro", "nuxt", "angular", "unknown"]);
export type Framework = z.infer<typeof FrameworkSchema>;

/** `flag` passes the port as `--port`; `env` passes it as `PORT`. */
export const PortBindingModeSchema = z.enum(["flag", "env"]);
export type PortBindingMode = z.infer<typeof PortBindingModeSchema>;

export const DetectedAppSchema = z
  .object({
    appDir: z.string().min(1),
    packageManager: PackageManagerSchema,
    scriptName: z.string().min(1),
    framework: FrameworkSchema,
    portBinding: PortBindingModeSchema,
    /** Carries `{port}` when `portBinding` is `flag`. */
    startCommandTemplate: z.string().min(1),
    source: z.enum(["config", "detected"]),
    warnings: z.array(z.string()),
  })
  .refine((app) => app.portBinding !== "flag" || app.startCommandTemplate.includes("{port}"), {
    message: "startCommandTemplate must contain {port} when portBinding is flag",
    path: ["startCommandTemplate"],
  });
export type DetectedApp = z.infer<typeof DetectedAppSchema>;

export const DetectResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("detected"), app: DetectedAppSchema }),
  z.object({ kind: z.literal("not-found"), reason: z.string(), hint: z.string() }),
]);
export type DetectResult = z.infer<typeof DetectResultSchema>;

// ---------------------------------------------------------------------------
// `@sentra` comment commands
// ---------------------------------------------------------------------------

const CommentScenarioKeySchema = HandTestFileSchema.shape.name;
const CommandProfileListSchema = z.array(BuiltInProfileIdSchema).max(5);

export const CommentCommandSchema = z.discriminatedUnion("kind", [
  /** Full run over the configured customer types. */
  z.object({ kind: z.literal("test") }),
  /** Named flows only; `unmatchedWords` are the words the parser could not map. */
  z.object({
    kind: z.literal("test-scoped"),
    testNames: z.array(CommentScenarioKeySchema).max(20),
    profiles: CommandProfileListSchema,
    unmatchedWords: z.array(z.string()),
  }),
  z.object({ kind: z.literal("retest") }),
  z.object({ kind: z.literal("explain"), problemRef: z.string().min(1).max(80) }),
  z.object({ kind: z.literal("coverage") }),
  z.object({ kind: z.literal("help"), reason: z.string() }),
]);
export type CommentCommand = z.infer<typeof CommentCommandSchema>;

// ---------------------------------------------------------------------------
// PR comment model
// ---------------------------------------------------------------------------

export const PrProblemSchema = z.object({
  /** Execution key of the failed scenario, as in `plan.json`. */
  scenarioKey: z.string().min(1),
  customerType: BuiltInProfileIdSchema,
  title: z.string().min(1).max(90),
  whatHappened: z.string().min(1).max(400),
  expected: z.string().min(1).max(300),
});
export type PrProblem = z.infer<typeof PrProblemSchema>;

/** A check that passed only after the vision model healed one of its click targets. */
export const PrHealedCheckSchema = z.object({
  /** Execution key of the healed check, as in `plan.json`. */
  scenarioKey: z.string().min(1),
  /** The testid, text or description the step asked for and the model located instead. */
  target: z.string(),
});
export type PrHealedCheck = z.infer<typeof PrHealedCheckSchema>;

export const CoverageSummarySchema = z.object({
  testedRoutes: z.array(z.string()),
  untestedRoutes: z.array(z.string()),
  testedScenarioIds: z.array(z.string()),
  discoveryTruncated: z.boolean(),
});
export type CoverageSummary = z.infer<typeof CoverageSummarySchema>;

const prCommentBase = {
  targetMode: TargetModeSchema.optional(),
  appUrl: TargetUrlSchema.optional(),
  allowWrites: z.boolean().optional(),
  /** Lowercase 40-hex commit the comment reports on. */
  commitSha: z.string().regex(/^[0-9a-f]{40}$/),
  trigger: z.enum(["push", "comment"]),
  /** Null when the run never reached the cloud. */
  usage: UsageSummarySchema.nullable(),
};

/** The single summary comment body. One variant per top-level outcome. */
export const PrCommentModelSchema = z.discriminatedUnion("status", [
  z.object({
    ...prCommentBase,
    status: z.literal("tested"),
    customerTypesTested: z.number().int().nonnegative(),
    checks: z.number().int().nonnegative(),
    problemCount: z.number().int().nonnegative(),
    testedProfiles: z.array(BuiltInProfileIdSchema),
    droppedProfiles: z.array(BuiltInProfileIdSchema),
    problems: z.array(PrProblemSchema),
    /** Execution keys that passed now and failed in the previous run. */
    resolvedSinceLastRun: z.array(z.string().min(1)),
    /** Checks that passed only after self-healing. Optional so old payloads render as before. */
    healed: z.array(PrHealedCheckSchema).optional(),
    /** "AI exploration skipped: <reason>", null when the AI ran or was off. */
    aiNote: z.string().nullable(),
    dashboardUrl: z.url(),
    replayUrl: z.url().nullable(),
    reportUrl: z.url().nullable(),
  }),
  z.object({
    ...prCommentBase,
    status: z.literal("over-quota"),
    quota: QuotaKindSchema,
    message: z.string(),
    upgradeUrl: z.url(),
  }),
  z.object({
    ...prCommentBase,
    status: z.literal("failed"),
    reason: z.string().min(1).max(500),
  }),
]);
export type PrCommentModel = z.infer<typeof PrCommentModelSchema>;

const commentReplyBase = {
  /** The command text, quoted in the reply. */
  commandText: z.string().max(300),
  author: z.string().min(1),
};

/** A reply to an `@sentra` comment. Every one is a new PR comment that quotes the command. */
export const CommentReplyModelSchema = z.discriminatedUnion("kind", [
  z.object({
    ...commentReplyBase,
    kind: z.literal("explain"),
    problemRef: z.string().min(1).max(80),
  }),
  z.object({
    ...commentReplyBase,
    kind: z.literal("explanation"),
    explanation: z.string().min(1).max(1200),
    reproSteps: z.array(z.string().min(1)).min(1).max(15),
    dashboardUrl: z.url().nullable(),
  }),
  z.object({
    ...commentReplyBase,
    kind: z.literal("coverage"),
    coverage: CoverageSummarySchema,
    dashboardUrl: z.url().nullable(),
  }),
  z.object({ ...commentReplyBase, kind: z.literal("no-previous-run") }),
  z.object({ ...commentReplyBase, kind: z.literal("help"), reason: z.string() }),
  z.object({ ...commentReplyBase, kind: z.literal("not-allowed") }),
  z.object({ ...commentReplyBase, kind: z.literal("fork-skipped") }),
  z.object({ ...commentReplyBase, kind: z.literal("test-result"), result: PrCommentModelSchema }),
]);
export type CommentReplyModel = z.infer<typeof CommentReplyModelSchema>;
