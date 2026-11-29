import { ModelChatRequestSchema, ModelChatResponseSchema } from "@sentra/contracts";
import type { ModelChatRequest } from "@sentra/contracts";
import type { ModelChatResult, ModelProvider, ModelProviderInfo } from "./provider";

export interface OpenAiCompatibleProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

/**
 * DeepSeek and any OpenAI-compatible chat-completions endpoint.
 * Configuration is injected; this package never reads the environment.
 */
export class OpenAiCompatibleProvider implements ModelProvider {
  readonly info: ModelProviderInfo;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor({ baseUrl, apiKey, model, timeoutMs, fetchImpl }: OpenAiCompatibleProviderConfig) {
    this.info = { name: "openai-compatible", model };
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.apiKey = apiKey;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl ?? fetch;
  }

  async chat(request: ModelChatRequest): Promise<ModelChatResult> {
    const parsedRequest = ModelChatRequestSchema.safeParse(request);
    if (!parsedRequest.success) {
      return { kind: "error", code: "invalid_request", message: "request does not match ModelChatRequest" };
    }
    const validRequest = parsedRequest.data;
    const startedAt = performance.now();
    const signal = AbortSignal.timeout(this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          model: this.info.model,
          messages: validRequest.messages,
          max_tokens: validRequest.maxOutputTokens,
          temperature: 0.2,
          ...(validRequest.responseFormat === "json" ? { response_format: { type: "json_object" } } : {}),
        }),
        signal,
      });
    } catch {
      return signal.aborted ? { kind: "unavailable", reason: "timeout" } : { kind: "unavailable", reason: "network error" };
    }

    if (response.status === 429) {
      const detail = await readBody({ response });
      return {
        kind: "over-quota",
        message: providerMessage({ detail }) ?? "provider rate limit reached",
        detail,
      };
    }
    if (response.status >= 500) {
      await discardBody({ response });
      return { kind: "unavailable", reason: `HTTP ${response.status}` };
    }
    if (!response.ok) {
      await discardBody({ response });
      return { kind: "error", code: `provider_http_${response.status}`, message: `provider answered HTTP ${response.status}` };
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      if (signal.aborted) {
        return { kind: "unavailable", reason: "timeout" };
      }
      return { kind: "error", code: "invalid_response", message: "provider response was not JSON" };
    }

    const root = asRecord({ value: payload });
    const choices = root?.choices;
    const firstChoice = Array.isArray(choices) ? asRecord({ value: choices[0] }) : null;
    const message = asRecord({ value: firstChoice?.message });
    const usage = asRecord({ value: root?.usage });
    const responseModel = typeof root?.model === "string" && root.model.length > 0 ? root.model : this.info.model;
    const parsedResponse = ModelChatResponseSchema.safeParse({
      content: message?.content,
      model: responseModel,
      inputTokens: usage?.prompt_tokens ?? null,
      outputTokens: usage?.completion_tokens ?? null,
      durationMs: performance.now() - startedAt,
      costUsd: null,
    });
    if (!parsedResponse.success) {
      return { kind: "error", code: "invalid_response", message: "provider response does not match ModelChatResponse" };
    }
    return { kind: "ok", response: parsedResponse.data };
  }
}

function asRecord({ value }: { value: unknown }): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** The provider's own message, when its error body has one. Never the request contents. */
function providerMessage({ detail }: { detail: unknown }): string | null {
  const root = asRecord({ value: detail });
  if (root === null) {
    return null;
  }
  const error = asRecord({ value: root.error });
  if (error !== null && typeof error.message === "string" && error.message.length > 0) {
    return error.message;
  }
  return typeof root.message === "string" && root.message.length > 0 ? root.message : null;
}

/** Parsed JSON when the body is JSON, the raw text otherwise, null when empty or unreadable. */
async function readBody({ response }: { response: Response }): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return null;
  }
  if (text.length === 0) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function discardBody({ response }: { response: Response }): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The connection is already gone; nothing left to release.
  }
}
