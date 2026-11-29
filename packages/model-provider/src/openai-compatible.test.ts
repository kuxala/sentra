import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, it } from "node:test";
import type { ModelChatRequest } from "@sentra/contracts";
import { OpenAiCompatibleProvider } from "./openai-compatible";

const API_KEY = "sk-test-key-that-must-never-surface";
const MODEL = "test-model";

interface CapturedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface RespondContext {
  request: CapturedRequest;
  response: ServerResponse;
  requestCount: number;
}

interface ProviderServerOptions {
  respond: (context: RespondContext) => void;
}

interface ProviderServer {
  baseUrl: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}

interface ChatCompletionRequestBody {
  model: string;
  messages: Array<{ role: string; content: string }>;
  max_tokens: number;
  temperature: number;
  response_format?: { type: string };
}

const servers: ProviderServer[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(async (server) => {
      await server.close();
    }),
  );
});

function readBody({ request }: { request: IncomingMessage }): Promise<string> {
  return new Promise((resolve, reject) => {
    request.setEncoding("utf8");
    let body = "";
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}

async function startProviderServer({ respond }: ProviderServerOptions): Promise<ProviderServer> {
  const requests: CapturedRequest[] = [];
  const server = createServer((incoming, response) => {
    readBody({ request: incoming })
      .then((body) => {
        const captured: CapturedRequest = {
          method: incoming.method ?? "",
          url: incoming.url ?? "",
          headers: incoming.headers,
          body,
        };
        requests.push(captured);
        respond({ request: captured, response, requestCount: requests.length });
      })
      .catch(() => {
        response.destroy();
      });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  const providerServer: ProviderServer = {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
  servers.push(providerServer);
  return providerServer;
}

function createProvider({ server, timeoutMs = 2000 }: { server: ProviderServer; timeoutMs?: number }): OpenAiCompatibleProvider {
  return new OpenAiCompatibleProvider({
    baseUrl: server.baseUrl,
    apiKey: API_KEY,
    model: MODEL,
    timeoutMs,
  });
}

function textRequest(): ModelChatRequest {
  return {
    purpose: "explain",
    messages: [{ role: "user", content: "Say hello" }],
    maxOutputTokens: 200,
    responseFormat: "text",
  };
}

function onlyRequest({ server }: { server: ProviderServer }): CapturedRequest {
  assert.equal(server.requests.length, 1);
  const [first] = server.requests;
  assert.ok(first);
  return first;
}

function sentBody({ server }: { server: ProviderServer }): ChatCompletionRequestBody {
  return JSON.parse(onlyRequest({ server }).body) as ChatCompletionRequestBody;
}

function completionPayload({ content, model }: { content: string; model: string }): string {
  return JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 1,
    model,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
  });
}

function stringsIn({ value }: { value: unknown }): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => stringsIn({ value: entry }));
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap((entry) => stringsIn({ value: entry }));
  }
  return [];
}

describe("OpenAiCompatibleProvider", () => {
  it("maps content and tokens from a successful completion", async () => {
    const server = await startProviderServer({
      respond: ({ response }) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(completionPayload({ content: "hello from provider", model: "test-model-2026" }));
      },
    });
    const provider = createProvider({ server });

    const result = await provider.chat(textRequest());

    assert.equal(result.kind, "ok");
    assert.equal(result.response.content, "hello from provider");
    assert.equal(result.response.inputTokens, 11);
    assert.equal(result.response.outputTokens, 7);
    assert.equal(result.response.model, "test-model-2026");
    assert.equal(result.response.costUsd, null);
    assert.ok(result.response.durationMs >= 0);

    const request = onlyRequest({ server });
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/chat/completions");
    assert.equal(request.headers.authorization, `Bearer ${API_KEY}`);
    assert.equal(request.headers["content-type"], "application/json");
    const body = sentBody({ server });
    assert.equal(body.model, MODEL);
    assert.equal(body.max_tokens, 200);
    assert.equal(body.temperature, 0.2);
    assert.deepEqual(body.messages, [{ role: "user", content: "Say hello" }]);
    assert.equal(body.response_format, undefined);
  });

  it("sends JSON response mode when the request asks for json", async () => {
    const server = await startProviderServer({
      respond: ({ response }) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(completionPayload({ content: "{}", model: MODEL }));
      },
    });
    const provider = createProvider({ server });

    const result = await provider.chat({ ...textRequest(), responseFormat: "json" });

    assert.equal(result.kind, "ok");
    assert.deepEqual(sentBody({ server }).response_format, { type: "json_object" });
  });

  it("returns over-quota with the provider message on HTTP 429", async () => {
    const payload = { error: { message: "quota exceeded for this month" } };
    const server = await startProviderServer({
      respond: ({ response }) => {
        response.writeHead(429, { "content-type": "application/json" });
        response.end(JSON.stringify(payload));
      },
    });
    const provider = createProvider({ server });

    const result = await provider.chat(textRequest());

    assert.equal(result.kind, "over-quota");
    assert.equal(result.message, "quota exceeded for this month");
    assert.deepEqual(result.detail, payload);
  });

  it("returns unavailable on HTTP 500", async () => {
    const server = await startProviderServer({
      respond: ({ response }) => {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "internal" } }));
      },
    });
    const provider = createProvider({ server });

    const result = await provider.chat(textRequest());

    assert.equal(result.kind, "unavailable");
    assert.equal(result.reason, "HTTP 500");
  });

  it("returns unavailable timeout when the provider never answers", async () => {
    const server = await startProviderServer({ respond: () => {} });
    const provider = createProvider({ server, timeoutMs: 200 });

    const result = await provider.chat(textRequest());

    assert.equal(result.kind, "unavailable");
    assert.equal(result.reason, "timeout");
  });

  it("rejects an invalid request without an HTTP call", async () => {
    const server = await startProviderServer({ respond: () => {} });
    const provider = createProvider({ server });

    const result = await provider.chat({ ...textRequest(), messages: [] });

    assert.equal(result.kind, "error");
    assert.equal(result.code, "invalid_request");
    assert.equal(server.requests.length, 0);
  });

  it("never returns the API key in a result", async () => {
    const server = await startProviderServer({
      respond: ({ response, requestCount }) => {
        if (requestCount === 1) {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(completionPayload({ content: "hello", model: MODEL }));
          return;
        }
        if (requestCount === 2) {
          response.writeHead(429, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: { message: "quota exceeded" } }));
          return;
        }
        response.writeHead(500, { "content-type": "text/plain" });
        response.end("server error");
      },
    });
    const provider = createProvider({ server });

    const results = [
      await provider.chat(textRequest()),
      await provider.chat(textRequest()),
      await provider.chat(textRequest()),
      await provider.chat({ ...textRequest(), messages: [] }),
    ];

    for (const result of results) {
      for (const text of stringsIn({ value: result })) {
        assert.ok(!text.includes(API_KEY), `result leaked the API key: ${text}`);
      }
    }
  });
});
