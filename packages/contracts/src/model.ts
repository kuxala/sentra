import * as z from "zod";
import { BuiltInProfileIdSchema, HandTestFileSchema } from "./run.js";
import { CloudRunIdSchema } from "./cloud.js";

/**
 * Model contracts. What `@sentra/model-provider` takes and returns, what the cloud proxy adds,
 * what one line of `model-calls.jsonl` records and the validated shape of every model output.
 *
 * Model output is untrusted: it is parsed here at the boundary before anything uses it.
 */

export const ModelPurposeSchema = z.enum(["explore", "summarize", "explain", "interpret"]);
export type ModelPurpose = z.infer<typeof ModelPurposeSchema>;

export const ModelMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string().min(1).max(60000),
});
export type ModelMessage = z.infer<typeof ModelMessageSchema>;

export const ModelChatRequestSchema = z.object({
  purpose: ModelPurposeSchema,
  messages: z.array(ModelMessageSchema).min(1).max(20),
  maxOutputTokens: z.number().int().min(1).max(4000),
  responseFormat: z.enum(["json", "text"]),
});
export type ModelChatRequest = z.infer<typeof ModelChatRequestSchema>;

/** Body of `POST /v1/model/chat`: the request plus the run it is billed to. */
export const CloudModelChatRequestSchema = ModelChatRequestSchema.extend({
  cloudRunId: CloudRunIdSchema,
});
export type CloudModelChatRequest = z.infer<typeof CloudModelChatRequestSchema>;

export const ModelChatResponseSchema = z.object({
  content: z.string(),
  model: z.string().min(1),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  /** Null while the price is unknown (Open item 6). */
  costUsd: z.number().nonnegative().nullable(),
});
export type ModelChatResponse = z.infer<typeof ModelChatResponseSchema>;

/** One line of `model-calls.jsonl`. */
export const ModelCallRecordSchema = z.object({
  at: z.iso.datetime(),
  purpose: ModelPurposeSchema,
  promptVersion: z.string().min(1),
  cloudRunId: CloudRunIdSchema.nullable(),
  outcome: z.enum(["ok", "invalid-output", "over-quota", "unavailable", "error"]),
  model: z.string().min(1).nullable(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  durationMs: z.number().nonnegative(),
});
export type ModelCallRecord = z.infer<typeof ModelCallRecordSchema>;

// ---------------------------------------------------------------------------
// Model output, parsed before use
// ---------------------------------------------------------------------------

/** AI-authored tests, in the existing `HandTestFile` format plus `clickText`. */
export const ExploreOutputSchema = z.object({
  tests: z.array(HandTestFileSchema).max(20),
});
export type ExploreOutput = z.infer<typeof ExploreOutputSchema>;

const SummarizedProblemSchema = z.object({
  scenarioKey: z.string().min(1),
  title: z.string().min(1).max(90),
  whatHappened: z.string().min(1).max(400),
  expected: z.string().min(1).max(300),
});

export const SummarizeOutputSchema = z.object({
  problems: z.array(SummarizedProblemSchema),
});
export type SummarizeOutput = z.infer<typeof SummarizeOutputSchema>;

export const ExplainOutputSchema = z.object({
  explanation: z.string().min(1).max(1200),
  reproSteps: z.array(z.string().min(1).max(200)).min(1).max(15),
});
export type ExplainOutput = z.infer<typeof ExplainOutputSchema>;

/** Free-text flow words mapped to existing test names and customer types. */
export const InterpretOutputSchema = z.object({
  testNames: z.array(z.string()).max(20),
  profiles: z.array(BuiltInProfileIdSchema).max(5),
});
export type InterpretOutput = z.infer<typeof InterpretOutputSchema>;
