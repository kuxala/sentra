import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { CloudModelChatRequest, CloudRunId, ModelCallRecord, ModelChatRequest, ModelChatResponse } from "@sentra/contracts";
import type { ModelChatResult, ModelProvider } from "@sentra/model-provider";
import type { CloudClient, CloudResult } from "./cloud-client";

/**
 * `ModelProvider` over Sentra Cloud's model proxy. The QA layer does not know where the model runs
 * and never sees the model key: the request goes to `/v1/model/chat` with the GitHub OIDC token.
 *
 * Every call, successful or not, appends one `ModelCallRecord` line to the call log
 * (`.sentra/cloud/<cloudRunId>/model-calls.jsonl`), without prompt or answer content.
 */

/** `chat` has no prompt version to report; the QA layer calls `chatWithVersion` when it has one. */
const UNVERSIONED_PROMPT = "unversioned";

export interface CloudModelProviderConfig {
  client: CloudClient;
  cloudRunId: CloudRunId;
  /** File path of the `model-calls.jsonl` log. */
  callLog: string;
}

export interface ChatWithVersionParams {
  request: ModelChatRequest;
  promptVersion: string;
}

interface RecordCallParams {
  request: ModelChatRequest;
  promptVersion: string;
  result: ModelChatResult;
  durationMs: number;
}

export class CloudModelProvider implements ModelProvider {
  private readonly client: CloudClient;
  private readonly cloudRunId: CloudRunId;
  private readonly callLog: string;

  constructor({ client, cloudRunId, callLog }: CloudModelProviderConfig) {
    this.client = client;
    this.cloudRunId = cloudRunId;
    this.callLog = callLog;
  }

  async chat(request: ModelChatRequest): Promise<ModelChatResult> {
    return this.chatWithVersion({ request, promptVersion: UNVERSIONED_PROMPT });
  }

  async chatWithVersion({ request, promptVersion }: ChatWithVersionParams): Promise<ModelChatResult> {
    const startedAt = performance.now();
    const cloudRequest: CloudModelChatRequest = { ...request, cloudRunId: this.cloudRunId };
    const result = toModelChatResult({ result: await this.client.modelChat({ request: cloudRequest }) });
    const durationMs = performance.now() - startedAt;
    await this.recordCall({ request, promptVersion, result, durationMs });
    return result;
  }

  private async recordCall({ request, promptVersion, result, durationMs }: RecordCallParams): Promise<void> {
    const record = buildRecord({ cloudRunId: this.cloudRunId, request, promptVersion, result, durationMs });
    try {
      await mkdir(dirname(this.callLog), { recursive: true });
      await appendFile(this.callLog, `${JSON.stringify(record)}\n`, "utf8");
    } catch (error) {
      // A failed log write must not fail the run; the record is diagnostics, not evidence.
      console.error(`[sentra] could not write ${this.callLog}: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
}

function toModelChatResult({ result }: { result: CloudResult<ModelChatResponse> }): ModelChatResult {
  switch (result.kind) {
    case "ok":
      return { kind: "ok", response: result.data };
    case "over-quota":
      return { kind: "over-quota", message: result.error.message, detail: result.error };
    case "failed":
      return result.status === 503
        ? { kind: "unavailable", reason: result.message }
        : { kind: "error", code: result.code, message: result.message };
  }
}

interface BuildRecordParams {
  cloudRunId: CloudRunId;
  request: ModelChatRequest;
  promptVersion: string;
  result: ModelChatResult;
  durationMs: number;
}

function buildRecord({ cloudRunId, request, promptVersion, result, durationMs }: BuildRecordParams): ModelCallRecord {
  const response = result.kind === "ok" ? result.response : null;
  return {
    at: new Date().toISOString(),
    purpose: request.purpose,
    promptVersion,
    cloudRunId,
    outcome: result.kind,
    model: response?.model ?? null,
    inputTokens: response?.inputTokens ?? null,
    outputTokens: response?.outputTokens ?? null,
    costUsd: response?.costUsd ?? null,
    durationMs,
  };
}
