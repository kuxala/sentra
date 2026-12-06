import * as z from "zod";
import { SkippedWalkthroughSchema, WalkthroughFileKindSchema } from "./run.js";

/** Model tier the orchestrator maps to a harness model: `fast` when ≤300 changed UI lines (tests and imports excluded), `default` otherwise. */
export const GoAuthorTierSchema = z.enum(["fast", "default"]);
export type GoAuthorTier = z.infer<typeof GoAuthorTierSchema>;

/** One walkthrough file an author must (re)write, with why. */
export const GoAuthoringDocSchema = z.object({
  file: z.string().min(1),
  /** `index`/`brief`: a base file of the walkthrough folder, not a doc. */
  kind: WalkthroughFileKindSchema,
  /** `coverage`: a fresh doc that must gain steps for the changed controls listed in `changed`. */
  status: z.enum(["stale", "missing", "uncovered", "coverage"]),
  changed: z.array(z.string()),
  invalid: z.array(z.string()),
  /** Target app of a new or coverage doc in a multi-app config. */
  app: z.string().optional(),
});
export type GoAuthoringDoc = z.infer<typeof GoAuthoringDocSchema>;

/** One `walkthrough validate` issue of a file an author was asked for and wrote: `step` is the step key when the issue is inside a step. */
export const GoValidationFailureSchema = z.object({
  file: z.string().min(1),
  step: z.string().nullable(),
  issue: z.string().min(1),
});
export type GoValidationFailure = z.infer<typeof GoValidationFailureSchema>;

/** One walkthrough author: `prompt` is a one-liner pointing at `<run>/agents/author-<doc>.prompt.md`; the orchestrator passes it verbatim. */
export const GoAuthorPromptSchema = z.object({ file: z.string().min(1), prompt: z.string().min(1) });
export type GoAuthorPrompt = z.infer<typeof GoAuthorPromptSchema>;

/** A route of a changed page: `path` from the router (or a route table key), `via` the changed file that leads to it, `source` the router `file:line`. */
export const GoAuthorRouteSchema = z.object({
  path: z.string().startsWith("/"),
  via: z.string().min(1),
  source: z.string().min(1),
});
export type GoAuthorRoute = z.infer<typeof GoAuthorRouteSchema>;

/** One target app an author writes steps for: URL, role names, a credential-free login recipe and the app's part of the diff. Never passwords. */
export const GoAuthorAppSchema = z.object({
  app: z.string().min(1),
  appUrl: z.url(),
  isDefault: z.boolean(),
  roles: z.array(z.string()),
  /** Login recipe in words (`open /login, type "Email", ...`); null when the app has no login block. */
  login: z.string().nullable(),
  changedFiles: z.array(z.string()),
  changedLines: z.array(z.string()),
  routes: z.array(GoAuthorRouteSchema),
  /** Route-table files of the app (`routeSources`) and router files the routes came from. */
  routeFiles: z.array(z.string()),
  notes: z.string().nullable(),
});
export type GoAuthorApp = z.infer<typeof GoAuthorAppSchema>;

/** `<run>/agents/author-context.json`: the whole input of a walkthrough author. No repo exploration beyond it. */
export const GoAuthorContextSchema = z.object({
  runId: z.string().min(1),
  scope: z.enum(["all", "diff"]),
  changedFiles: z.array(z.string()),
  /** At most 80 behaviour-relevant changed lines, UI files first, each `path:+line`. */
  changedLines: z.array(z.string()),
  changedLineCount: z.number().int().nonnegative(),
  /** Mapped route patterns and crawled paths, brief routes, and paths opened by docs not skipped. */
  routes: z.array(z.string()),
  /** Source files of the mapped routes (route tables): the files a scope-all author may read to find a page. */
  routeFiles: z.array(z.string()),
  /** Saved docs left out of this run (absent on this branch); authors keep their `index.json` entries and never rewrite them. */
  skippedDocs: z.array(SkippedWalkthroughSchema),
  notes: z.string().nullable(),
  accountRoles: z.array(z.string()),
  /** Target apps: the apps the diff touches (diff scope) or every app (scope all). One entry for a single-app config. */
  apps: z.array(GoAuthorAppSchema),
  /** Changed files outside every app's source roots that no app imports (back end, shared config). */
  sharedFiles: z.array(z.string()),
  docs: z.array(GoAuthoringDocSchema),
  maxStepsPerFlow: z.number().int().positive(),
  maxChaosTests: z.number().int().nonnegative(),
});
export type GoAuthorContext = z.infer<typeof GoAuthorContextSchema>;

export const GoStageTimingSchema = z.object({ stage: z.string().min(1), durationMs: z.number().nonnegative() });
export type GoStageTiming = z.infer<typeof GoStageTimingSchema>;

/** A failure `sr go` classified by rule, without a model. */
export const GoRuleTriageSchema = z.object({
  executionKey: z.string().min(1),
  outcome: z.enum(["flaky", "inconclusive", "retired", "known"]),
  rule: z.string().min(1),
});
export type GoRuleTriage = z.infer<typeof GoRuleTriageSchema>;

/** One reproduced, baseline-eligible bug with its fix worktree: the fixer's whole input. */
export const GoFixJobSchema = z.object({
  bugId: z.string().min(1),
  worktreePath: z.string().min(1),
  reproPath: z.string().min(1),
  notePath: z.string().nullable(),
});
export type GoFixJob = z.infer<typeof GoFixJobSchema>;

/** A confirmed bug `sr go` could not hand to a fixer, with why (not reproduced, not baseline-eligible). */
export const GoFixSkipSchema = z.object({ bugId: z.string().min(1), reason: z.string().min(1) });
export type GoFixSkip = z.infer<typeof GoFixSkipSchema>;

const goBase = {
  runId: z.string().min(1),
  runFolder: z.string().min(1),
  timings: z.array(GoStageTimingSchema),
  wallMs: z.number().nonnegative(),
};

/** The one JSON line `sr go` prints last. Every non-`done` status names what the orchestrator does next. */
export const GoResultSchema = z.discriminatedUnion("status", [
  z.object({
    ...goBase,
    status: z.literal("needs-authoring"),
    tier: GoAuthorTierSchema,
    contextPath: z.string().min(1),
    docs: z.array(GoAuthoringDocSchema),
    prompts: z.array(GoAuthorPromptSchema),
    chaos: z.boolean(),
    skipped: z.array(SkippedWalkthroughSchema),
  }),
  z.object({
    ...goBase,
    status: z.literal("validation-failed"),
    tier: GoAuthorTierSchema,
    contextPath: z.string().min(1),
    failures: z.array(GoValidationFailureSchema),
    docs: z.array(GoAuthoringDocSchema),
    prompts: z.array(GoAuthorPromptSchema),
  }),
  z.object({ ...goBase, status: z.literal("needs-triage"), retryPath: z.string().min(1), executionKeys: z.array(z.string()), ruleTriage: z.array(GoRuleTriageSchema) }),
  z.object({
    ...goBase,
    status: z.literal("needs-fix"),
    bugIds: z.array(z.string()),
    fixes: z.array(GoFixJobSchema),
    skipped: z.array(GoFixSkipSchema),
    ruleTriage: z.array(GoRuleTriageSchema),
  }),
  z.object({ ...goBase, status: z.literal("done"), reportPath: z.string().nullable(), summary: z.string(), ruleTriage: z.array(GoRuleTriageSchema) }),
  z.object({ status: z.literal("failed"), code: z.string().min(1), message: z.string(), runId: z.string().nullable(), timings: z.array(GoStageTimingSchema), wallMs: z.number().nonnegative() }),
]);
export type GoResult = z.infer<typeof GoResultSchema>;

/** `<run>/agents/go-handoff.json`: when `sr go` handed work to an agent; on resume, a hand-off with no recorded span is recorded as its wall time. */
export const GoHandoffSchema = z.object({
  role: z.enum(["walkthrough", "triage", "fixer"]),
  at: z.iso.datetime(),
});
export type GoHandoff = z.infer<typeof GoHandoffSchema>;

export const GoAuthoringNeedSchema = z.object({ file: z.string().min(1), fingerprint: z.string().min(1) });
export type GoAuthoringNeed = z.infer<typeof GoAuthoringNeedSchema>;

/** `<run>/agents/go-authoring.json`: the needs of the last `needs-authoring` hand-off; a resume that would ask for an identical need fails instead of looping. */
export const GoAuthoringRequestSchema = z.object({
  needs: z.array(GoAuthoringNeedSchema),
  at: z.iso.datetime(),
});
export type GoAuthoringRequest = z.infer<typeof GoAuthoringRequestSchema>;
