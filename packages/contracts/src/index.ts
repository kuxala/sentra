import * as z from "zod";

/** What a run is pointed at: a local checkout and the app started from it. */
export const RunInputSchema = z.object({
  repoPath: z.string().min(1),
  appUrl: z.url(),
  startCommand: z.string().min(1),
});
export type RunInput = z.infer<typeof RunInputSchema>;

/** One verification run. Add fields here as the stages need them. */
export const RunSchema = z.object({
  id: z.string().min(1),
  input: RunInputSchema,
});
export type Run = z.infer<typeof RunSchema>;

/** Recorded on every agent step so speed and cost per run can be computed. */
export const StepMetricsSchema = z.object({
  model: z.string().min(1),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  durationMs: z.number().nonnegative(),
});
export type StepMetrics = z.infer<typeof StepMetricsSchema>;

/** Which system drives the browsers in the click race. */
export const RaceSideIdSchema = z.enum(["sonnet", "local"]);
export type RaceSideId = z.infer<typeof RaceSideIdSchema>;

export const RaceSideSchema = z.object({
  side: RaceSideIdSchema,
  label: z.string().min(1),
  browsers: z.number().int().positive(),
});
export type RaceSide = z.infer<typeof RaceSideSchema>;

export const RaceStartedEventSchema = z.object({
  type: z.literal("race_started"),
  at: z.number().nonnegative(),
  cases: z.number().int().positive(),
  sides: z.array(RaceSideSchema).min(1),
});
export type RaceStartedEvent = z.infer<typeof RaceStartedEventSchema>;

/** One click attempt. `click` is in viewport pixels; null means no answer, counted as wrong. */
export const RaceStepEventSchema = z.object({
  type: z.literal("step"),
  at: z.number().nonnegative(),
  side: RaceSideIdSchema,
  browser: z.number().int().nonnegative(),
  caseId: z.string().min(1),
  instruction: z.string().min(1),
  viewport: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  click: z.object({ x: z.number(), y: z.number() }).nullable(),
  hit: z.boolean(),
  modelMs: z.number().nonnegative(),
  costUsd: z.number().nonnegative(),
  screenshot: z.string().min(1),
});
export type RaceStepEvent = z.infer<typeof RaceStepEventSchema>;

export const RaceFinishedEventSchema = z.object({
  type: z.literal("race_finished"),
  at: z.number().nonnegative(),
});
export type RaceFinishedEvent = z.infer<typeof RaceFinishedEventSchema>;

export const RaceEventSchema = z.discriminatedUnion("type", [
  RaceStartedEventSchema,
  RaceStepEventSchema,
  RaceFinishedEventSchema,
]);
export type RaceEvent = z.infer<typeof RaceEventSchema>;
