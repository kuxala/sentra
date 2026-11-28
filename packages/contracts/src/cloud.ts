import * as z from "zod";
import { BuiltInProfileIdSchema } from "./run.js";

/**
 * Sentra Cloud contracts. Every shape that crosses the CLI <-> cloud boundary: identity, upload,
 * quota and usage. The read model of a hosted run reuses `dashboard.ts` unchanged.
 *
 * `cloud.ts` must not import from `cli.ts`; `cli.ts` imports `UsageSummarySchema` and
 * `QuotaKindSchema` from here.
 */

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------

const OwnerIdSchema = z.string().regex(/^\d+$/);
const RunTriggerSchema = z.enum(["push", "comment"]);
const ShaSchema = z.string().regex(/^[0-9a-f]{40}$/);
const UploadLimitsSchema = z.object({
  maxFileBytes: z.number().int().positive(),
  maxTotalBytes: z.number().int().positive(),
  maxFiles: z.number().int().positive(),
});

/** `c` plus 24 lowercase hex characters, random. The capability part of every hosted URL. */
export const CloudRunIdSchema = z.string().regex(/^c[0-9a-f]{24}$/);
export type CloudRunId = z.infer<typeof CloudRunIdSchema>;

/** Same rule as `apps/api/src/run-folders/run-id.ts`: the local run id becomes a folder name. */
export const LocalRunIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  .refine((value) => !value.includes(".."), { message: "run id must not contain '..'" });
export type LocalRunId = z.infer<typeof LocalRunIdSchema>;

/** Path of one uploaded file, relative to its area root. Never absolute, never a traversal. */
export const CloudFilePathSchema = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !value.includes("\\") &&
      !/[\u0000-\u001f]/.test(value) &&
      !value.split("/").some((segment) => segment === "" || segment === "." || segment === ".."),
    { message: "path must be a safe relative path" },
  );
export type CloudFilePath = z.infer<typeof CloudFilePathSchema>;

// ---------------------------------------------------------------------------
// Plans and quota
// ---------------------------------------------------------------------------

export const PlanTierSchema = z.enum(["free", "pro", "team"]);
export type PlanTier = z.infer<typeof PlanTierSchema>;

/** `null` is fair use: no fixed limit for that counter on this tier. */
export const PlanLimitsSchema = z.object({
  runsPerMonth: z.number().int().positive().nullable(),
  maxBrowserSlots: z.number().int().min(1).max(50),
  maxProfiles: z.number().int().min(1).max(5),
  aiCallsPerMonth: z.number().int().nonnegative().nullable(),
  aiTokensPerMonth: z.number().int().nonnegative().nullable(),
  privateRepos: z.number().int().nonnegative().nullable(),
});
export type PlanLimits = z.infer<typeof PlanLimitsSchema>;

/** `apps/cloud/config/plans.json`, overridable by `SENTRA_PLANS_FILE`. */
export const PlansConfigSchema = z.object({
  retentionDays: z.number().int().min(1).max(90),
  upgradeUrl: z.url(),
  uploadLimits: UploadLimitsSchema,
  tiers: z.strictObject({
    free: PlanLimitsSchema,
    pro: PlanLimitsSchema,
    team: PlanLimitsSchema,
  }),
});
export type PlansConfig = z.infer<typeof PlansConfigSchema>;

/** `<dataDir>/accounts.json`: owner id to tier. Everyone starts on free. */
export const AccountPlanAssignmentsSchema = z.record(OwnerIdSchema, PlanTierSchema);
export type AccountPlanAssignments = z.infer<typeof AccountPlanAssignmentsSchema>;

export const QuotaKindSchema = z.enum(["runs", "private-repos", "ai-calls", "ai-tokens"]);
export type QuotaKind = z.infer<typeof QuotaKindSchema>;

/** `YYYY-MM` in UTC. */
export const UsagePeriodSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export type UsagePeriod = z.infer<typeof UsagePeriodSchema>;

/** `<dataDir>/usage/<ownerId>/<YYYY-MM>.json`. */
export const UsageCounterSchema = z.object({
  ownerId: OwnerIdSchema,
  ownerLogin: z.string().min(1),
  period: UsagePeriodSchema,
  runs: z.number().int().nonnegative(),
  aiCalls: z.number().int().nonnegative(),
  aiInputTokens: z.number().int().nonnegative(),
  aiOutputTokens: z.number().int().nonnegative(),
  privateRepositoryIds: z
    .array(z.string().min(1))
    .refine((value) => new Set(value).size === value.length, { message: "repository ids must be unique" }),
});
export type UsageCounter = z.infer<typeof UsageCounterSchema>;

/** What the CLI prints and the PR comment shows; also the body of an over-quota answer. */
export const UsageSummarySchema = z.object({
  plan: PlanTierSchema,
  period: UsagePeriodSchema,
  runsUsed: z.number().int().nonnegative(),
  runsLimit: z.number().int().positive().nullable(),
  aiCallsUsed: z.number().int().nonnegative(),
  aiCallsLimit: z.number().int().nonnegative().nullable(),
  aiTokensUsed: z.number().int().nonnegative(),
  aiTokensLimit: z.number().int().nonnegative().nullable(),
  privateReposUsed: z.number().int().nonnegative(),
  privateReposLimit: z.number().int().nonnegative().nullable(),
  upgradeUrl: z.url(),
});
export type UsageSummary = z.infer<typeof UsageSummarySchema>;

/** Error body for every cloud endpoint. */
export const CloudErrorSchema = z.object({
  error: z.string().regex(/^[a-z][a-z0-9_]*$/),
  message: z.string().optional(),
});
export type CloudError = z.infer<typeof CloudErrorSchema>;

/** HTTP 429 body of `/v1/runs/start` and `/v1/model/chat`. */
export const OverQuotaErrorSchema = z.object({
  error: z.literal("over_quota"),
  quota: QuotaKindSchema,
  message: z.string(),
  usage: UsageSummarySchema,
});
export type OverQuotaError = z.infer<typeof OverQuotaErrorSchema>;

// ---------------------------------------------------------------------------
// GitHub Actions identity
// ---------------------------------------------------------------------------

export const RepositoryVisibilitySchema = z.enum(["public", "private", "internal"]);
export type RepositoryVisibility = z.infer<typeof RepositoryVisibilitySchema>;

/** Verified claims of a GitHub Actions OIDC token with audience `sentra-cloud`. */
export const GithubIdentitySchema = z.object({
  repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  repositoryId: OwnerIdSchema,
  repositoryOwner: z.string().min(1),
  repositoryOwnerId: OwnerIdSchema,
  repositoryVisibility: RepositoryVisibilitySchema,
  ref: z.string().min(1),
  sha: ShaSchema,
  eventName: z.string().min(1),
  workflowRunId: OwnerIdSchema,
  actor: z.string().min(1),
});
export type GithubIdentity = z.infer<typeof GithubIdentitySchema>;

// ---------------------------------------------------------------------------
// Runs: start, upload, complete
// ---------------------------------------------------------------------------

export const RunStartKindSchema = z.enum(["test", "reply"]);
export type RunStartKind = z.infer<typeof RunStartKindSchema>;

export const RunStartRequestSchema = z.object({
  idempotencyKey: z.string().min(1).max(200),
  kind: RunStartKindSchema,
  trigger: RunTriggerSchema,
  headSha: ShaSchema,
  prNumber: z.number().int().positive().nullable(),
  requestedProfiles: z.array(BuiltInProfileIdSchema).min(1).max(5),
  requestedSlots: z.number().int().min(1).max(50),
  wantsAi: z.boolean(),
  cliVersion: z.string().min(1),
});
export type RunStartRequest = z.infer<typeof RunStartRequestSchema>;

/** Answer of `POST /v1/runs/start`. `usage` already counts this run. */
export const RunGrantSchema = z.object({
  status: z.literal("granted"),
  cloudRunId: CloudRunIdSchema,
  grantedProfiles: z.array(BuiltInProfileIdSchema),
  droppedProfiles: z.array(BuiltInProfileIdSchema),
  grantedSlots: z.number().int().min(1).max(50),
  ai: z.object({
    allowed: z.boolean(),
    reason: z.string().nullable(),
  }),
  usage: UsageSummarySchema,
  expiresAt: z.iso.datetime(),
  dashboardUrl: z.url(),
  uploadLimits: UploadLimitsSchema,
});
export type RunGrant = z.infer<typeof RunGrantSchema>;

export const UploadAreaSchema = z.enum(["run", "artifact"]);
export type UploadArea = z.infer<typeof UploadAreaSchema>;

/** One line of the upload manifest, also the body of `PUT /v1/runs/:cloudRunId/files`. */
export const UploadReceiptSchema = z.object({
  area: UploadAreaSchema,
  path: CloudFilePathSchema,
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type UploadReceipt = z.infer<typeof UploadReceiptSchema>;

export const UploadManifestSchema = z.object({
  localRunId: LocalRunIdSchema,
  files: z.array(UploadReceiptSchema).min(1).max(5000),
  /** Artifact-area path of the HTML report, null when the run produced none. */
  reportPath: CloudFilePathSchema.nullable(),
  /** Artifact-area path of the replay (video or slideshow), null when the run produced none. */
  replayPath: CloudFilePathSchema.nullable(),
});
export type UploadManifest = z.infer<typeof UploadManifestSchema>;

/** Answer of `POST /v1/runs/:cloudRunId/complete`. */
export const UploadCompleteSchema = z.object({
  cloudRunId: CloudRunIdSchema,
  dashboardUrl: z.url(),
  reportUrl: z.url().nullable(),
  replayUrl: z.url().nullable(),
  expiresAt: z.iso.datetime(),
});
export type UploadComplete = z.infer<typeof UploadCompleteSchema>;

/** Answer of `GET /v1/runs/latest`. */
export const LatestRunSchema = z.object({
  cloudRunId: CloudRunIdSchema,
  localRunId: LocalRunIdSchema,
  headSha: ShaSchema,
  dashboardUrl: z.url(),
  completedAt: z.iso.datetime(),
});
export type LatestRun = z.infer<typeof LatestRunSchema>;

// ---------------------------------------------------------------------------
// Stored run metadata
// ---------------------------------------------------------------------------

/** `reply-only` is a comment command grant that never uploads run files. */
export const CloudRunStatusSchema = z.enum(["uploading", "ready", "reply-only"]);
export type CloudRunStatus = z.infer<typeof CloudRunStatusSchema>;

/** `<dataDir>/cloud-runs/<cloudRunId>/meta.json`. */
export const CloudRunMetaSchema = z.object({
  cloudRunId: CloudRunIdSchema,
  ownerId: OwnerIdSchema,
  repository: z.string().min(1),
  repositoryId: OwnerIdSchema,
  visibility: RepositoryVisibilitySchema,
  prNumber: z.number().int().positive().nullable(),
  headSha: ShaSchema,
  trigger: RunTriggerSchema,
  kind: RunStartKindSchema,
  plan: PlanTierSchema,
  status: CloudRunStatusSchema,
  localRunId: LocalRunIdSchema.nullable(),
  idempotencyKey: z.string().min(1).max(200),
  createdAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime(),
  totalBytes: z.number().int().nonnegative(),
});
export type CloudRunMeta = z.infer<typeof CloudRunMetaSchema>;
