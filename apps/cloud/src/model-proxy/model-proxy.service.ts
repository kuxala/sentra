import type { CloudModelChatRequest, GithubIdentity, ModelChatResponse, UsageSummary } from "@sentra/contracts";
import { OpenAiCompatibleProvider } from "@sentra/model-provider";
import type { ModelProvider } from "@sentra/model-provider";
import type { CloudModelConfig } from "../config/cloud.config";
import type { RunStorage } from "../storage/run-storage";
import type { AiQuotaKind, UsageService } from "../usage/usage.service";

/**
 * The only place Sentra's model key is used. The key stays in this process: callers send a
 * `CloudModelChatRequest`, never a model, base URL or temperature, and only the answer goes back.
 */

const DEFAULT_PER_RUN_CALL_LIMIT = 15;
const PROVIDER_TIMEOUT_MS = 60_000;

export interface ModelProxyServiceParams {
  /** Null when the server has no model configured: every chat answers `unavailable`. */
  provider: ModelProvider | null;
  storage: RunStorage;
  usage: UsageService;
  now: () => Date;
  /** Model calls allowed for one cloud run. The default is 15. */
  perRunCallLimit?: number;
}

export interface ChatParams {
  identity: GithubIdentity;
  request: CloudModelChatRequest;
}

export type ModelProxyResult =
  | { status: "ok"; response: ModelChatResponse }
  | { status: "unavailable"; message: string }
  | { status: "not-found" }
  | { status: "over-quota"; quota: AiQuotaKind; message: string; usage: UsageSummary }
  | { status: "error"; code: string };

export interface CreateModelProviderParams {
  model: CloudModelConfig | null;
}

interface ChatLogParams {
  identity: GithubIdentity;
  request: CloudModelChatRequest;
  result: ModelProxyResult;
  durationMs: number;
}

export class ModelProxyService {
  private readonly provider: ModelProvider | null;
  private readonly storage: RunStorage;
  private readonly usage: UsageService;
  private readonly now: () => Date;
  private readonly perRunCallLimit: number;
  /** Calls made per cloud run in this process; resets on restart, the monthly budget is the real cap. */
  private readonly callsPerRun = new Map<string, number>();

  constructor({ provider, storage, usage, now, perRunCallLimit }: ModelProxyServiceParams) {
    this.provider = provider;
    this.storage = storage;
    this.usage = usage;
    this.now = now;
    this.perRunCallLimit = perRunCallLimit ?? DEFAULT_PER_RUN_CALL_LIMIT;
  }

  async chat({ identity, request }: ChatParams): Promise<ModelProxyResult> {
    const startedAt = performance.now();
    const result = await this.handleChat({ identity, request });
    this.logChat({ identity, request, result, durationMs: performance.now() - startedAt });
    return result;
  }

  private async handleChat({ identity, request }: ChatParams): Promise<ModelProxyResult> {
    if (this.provider === null) {
      return { status: "unavailable", message: "AI is not configured on this server" };
    }

    const meta = await this.storage.readMeta({ cloudRunId: request.cloudRunId });
    if (meta === null || meta.repositoryId !== identity.repositoryId) {
      return { status: "not-found" };
    }

    const budget = await this.usage.checkAiBudget({ identity });
    if (budget.status === "over-quota") {
      return { status: "over-quota", quota: budget.quota, message: budget.message, usage: budget.usage };
    }

    const calls = (this.callsPerRun.get(request.cloudRunId) ?? 0) + 1;
    this.callsPerRun.set(request.cloudRunId, calls);
    if (calls > this.perRunCallLimit) {
      return {
        status: "over-quota",
        quota: "ai-calls",
        message: "per-run AI call limit reached",
        usage: await this.usage.summary({ identity }),
      };
    }

    const upstream = await this.provider.chat({
      purpose: request.purpose,
      messages: request.messages,
      maxOutputTokens: request.maxOutputTokens,
      responseFormat: request.responseFormat,
    });

    if (upstream.kind === "ok") {
      await this.usage.chargeAi({
        identity,
        inputTokens: upstream.response.inputTokens,
        outputTokens: upstream.response.outputTokens,
      });
      return { status: "ok", response: upstream.response };
    }
    if (upstream.kind === "error") {
      return { status: "error", code: upstream.code };
    }
    return { status: "unavailable", message: "AI provider unavailable" };
  }

  /** Metadata only: never the messages, never the key. */
  private logChat({ identity, request, result, durationMs }: ChatLogParams): void {
    const response = result.status === "ok" ? result.response : null;
    console.info(
      `[model-proxy] at=${this.now().toISOString()} purpose=${request.purpose} cloudRunId=${request.cloudRunId} ownerId=${identity.repositoryOwnerId} inputTokens=${response === null ? "null" : response.inputTokens} outputTokens=${response === null ? "null" : response.outputTokens} durationMs=${Math.round(durationMs)} outcome=${result.status}`,
    );
  }
}

/** Built from `CloudConfig.model`; null when the server has no model configured. */
export function createModelProviderFromConfig({ model }: CreateModelProviderParams): OpenAiCompatibleProvider | null {
  if (model === null) {
    return null;
  }
  return new OpenAiCompatibleProvider({
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
    model: model.modelId,
    timeoutMs: PROVIDER_TIMEOUT_MS,
  });
}
