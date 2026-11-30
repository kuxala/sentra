import * as z from "zod";

/** Model tier the orchestrator maps to a harness model: `fast` for small diffs, `default` otherwise. */
export const GoAuthorTierSchema = z.enum(["fast", "default"]);
export type GoAuthorTier = z.infer<typeof GoAuthorTierSchema>;

/** One walkthrough file an author must (re)write, with why. */
export const GoAuthoringDocSchema = z.object({
  file: z.string().min(1),
  status: z.enum(["stale", "missing", "uncovered"]),
  changed: z.array(z.string()),
  invalid: z.array(z.string()),
});
export type GoAuthoringDoc = z.infer<typeof GoAuthoringDocSchema>;

/** `<run>/agents/author-context.json`: the whole input of a walkthrough author. No repo exploration beyond it. */
export const GoAuthorContextSchema = z.object({
  runId: z.string().min(1),
  scope: z.enum(["all", "diff"]),
  changedFiles: z.array(z.string()),
  /** At most 200 changed lines, most relevant first (UI files before others), each `path:+line`. */
  changedLines: z.array(z.string()),
  changedLineCount: z.number().int().nonnegative(),
  routes: z.array(z.string()),
  notes: z.string().nullable(),
  accountRoles: z.array(z.string()),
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
  outcome: z.enum(["flaky", "inconclusive", "retired"]),
  rule: z.string().min(1),
});
export type GoRuleTriage = z.infer<typeof GoRuleTriageSchema>;

const goBase = {
  runId: z.string().min(1),
  runFolder: z.string().min(1),
  timings: z.array(GoStageTimingSchema),
  wallMs: z.number().nonnegative(),
};

/** The one JSON line `sr go` prints last. Every non-`done` status names what the orchestrator does next. */
export const GoResultSchema = z.discriminatedUnion("status", [
  z.object({ ...goBase, status: z.literal("needs-authoring"), tier: GoAuthorTierSchema, contextPath: z.string().min(1), docs: z.array(GoAuthoringDocSchema), chaos: z.boolean() }),
  z.object({ ...goBase, status: z.literal("needs-triage"), retryPath: z.string().min(1), executionKeys: z.array(z.string()), ruleTriage: z.array(GoRuleTriageSchema) }),
  z.object({ ...goBase, status: z.literal("needs-fix"), bugIds: z.array(z.string()), ruleTriage: z.array(GoRuleTriageSchema) }),
  z.object({ ...goBase, status: z.literal("done"), reportPath: z.string().nullable(), summary: z.string(), ruleTriage: z.array(GoRuleTriageSchema) }),
  z.object({ status: z.literal("failed"), code: z.string().min(1), message: z.string(), runId: z.string().nullable(), timings: z.array(GoStageTimingSchema), wallMs: z.number().nonnegative() }),
]);
export type GoResult = z.infer<typeof GoResultSchema>;
