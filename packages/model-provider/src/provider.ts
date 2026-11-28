import type { ModelChatRequest, ModelChatResponse } from "@sentra/contracts";

/** What a provider is wired to, for logs and records. */
export interface ModelProviderInfo {
  name: string;
  model: string;
}

/**
 * Expected failures are returned, never thrown: callers decide whether to retry,
 * fall back or report. `over-quota` and `unavailable` are routine; `error` means the
 * request or the provider response was wrong.
 */
export type ModelChatResult =
  | { kind: "ok"; response: ModelChatResponse }
  | { kind: "over-quota"; message: string; detail: unknown }
  | { kind: "unavailable"; reason: string }
  | { kind: "error"; code: string; message: string };

export interface ModelProvider {
  chat(request: ModelChatRequest): Promise<ModelChatResult>;
}
