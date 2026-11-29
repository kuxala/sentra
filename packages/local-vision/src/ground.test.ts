import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Viewport } from "@sentra/contracts";
import { GROUNDING_TIMEOUT_POLICY, groundOnScreenshot } from "./ground";
import type { GroundingBudget, GroundingResult } from "./ground";

const MODEL_LABEL = "UI-Venus-1.5-2B Q4_K_M";
const BASE_URL = "http://127.0.0.1:18080";
const INSTRUCTION = "Click the Add to cart button";
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const PNG_BASE64 = Buffer.from(PNG_BYTES).toString("base64");

const DESKTOP: Viewport = { width: 1440, height: 900 };
const MOBILE: Viewport = { width: 390, height: 844 };

interface CapturedRequest {
  url: string;
  body: string;
  accept: string | null;
  redirect: RequestInit["redirect"];
  signal: AbortSignal | null;
}

interface FetchRecorder {
  fetchImpl: typeof fetch;
  requests: CapturedRequest[];
}

interface RecorderOptions {
  respond: (request: CapturedRequest) => Response | Promise<Response>;
}

interface CapturedContentPart {
  type: string;
  text?: string;
  image_url?: { url: string };
}

interface CapturedChatBody {
  messages: Array<{ role: string; content: CapturedContentPart[] }>;
  temperature: number;
  max_tokens: number;
  stream?: boolean;
}

interface GroundOptions {
  recorder: FetchRecorder;
  viewport?: Viewport;
  budget?: GroundingBudget;
  timeoutMs?: number;
  baseUrl?: string;
  instruction?: string;
}

function recordFetch({ respond }: RecorderOptions): FetchRecorder {
  const requests: CapturedRequest[] = [];
  const fetchImpl = async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ): Promise<Response> => {
    const request: CapturedRequest = {
      url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      body: typeof init?.body === "string" ? init.body : "",
      accept: new Headers(init?.headers).get("accept"),
      redirect: init?.redirect,
      signal: init?.signal ?? null,
    };
    requests.push(request);
    return respond(request);
  };
  return { fetchImpl: fetchImpl as typeof fetch, requests };
}

function chatCompletion({ content }: { content: string }): Response {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      created: 1,
      model: "ui-venus",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function callGround({
  recorder,
  viewport = DESKTOP,
  budget = "warm",
  timeoutMs,
  baseUrl = BASE_URL,
  instruction = INSTRUCTION,
}: GroundOptions): Promise<GroundingResult> {
  return groundOnScreenshot({
    screenshot: PNG_BYTES,
    viewport,
    instruction,
    baseUrl,
    modelLabel: MODEL_LABEL,
    budget,
    timeoutMs,
    fetchImpl: recorder.fetchImpl,
  });
}

function sentBody({ recorder }: { recorder: FetchRecorder }): CapturedChatBody {
  const [first] = recorder.requests;
  assert.ok(first !== undefined, "expected exactly one request");
  return JSON.parse(first.body) as CapturedChatBody;
}

function sentText({ recorder }: { recorder: FetchRecorder }): string {
  const parts = sentBody({ recorder }).messages[0]?.content ?? [];
  const part = parts.find((entry) => entry.type === "text");
  assert.ok(part?.text !== undefined, "expected a text part");
  return part.text;
}

function sentImageUrl({ recorder }: { recorder: FetchRecorder }): string {
  const parts = sentBody({ recorder }).messages[0]?.content ?? [];
  const part = parts.find((entry) => entry.type === "image_url");
  assert.ok(part?.image_url !== undefined, "expected an image part");
  return part.image_url.url;
}

describe("groundOnScreenshot", () => {
  it("maps a point to CSS pixels at a desktop viewport", async () => {
    const recorder = recordFetch({ respond: () => chatCompletion({ content: "[500,250]" }) });

    const result = await callGround({ recorder });

    assert.equal(result.kind, "found");
    if (result.kind !== "found") {
      return;
    }
    assert.deepEqual(result.rawPoint, { x: 500, y: 250 });
    assert.deepEqual(result.point, { x: 720, y: 225 });
    assert.equal(result.modelLabel, MODEL_LABEL);
    assert.ok(result.durationMs >= 0);
  });

  it("maps the same point to CSS pixels at a mobile viewport", async () => {
    const recorder = recordFetch({ respond: () => chatCompletion({ content: "[500,500]" }) });

    const result = await callGround({ recorder, viewport: MOBILE });

    assert.equal(result.kind, "found");
    if (result.kind !== "found") {
      return;
    }
    assert.deepEqual(result.point, { x: 195, y: 422 });
  });

  it("takes the first point and ignores text around it", async () => {
    const recorder = recordFetch({
      respond: () => chatCompletion({ content: 'I think the button is at [100,200]; ignore [900,900].' }),
    });

    const result = await callGround({ recorder });

    assert.equal(result.kind, "found");
    if (result.kind !== "found") {
      return;
    }
    assert.deepEqual(result.rawPoint, { x: 100, y: 200 });
  });

  it("takes the first of two points", async () => {
    const recorder = recordFetch({ respond: () => chatCompletion({ content: "[40,60] [70,80]" }) });

    const result = await callGround({ recorder });

    assert.equal(result.kind, "found");
    if (result.kind !== "found") {
      return;
    }
    assert.deepEqual(result.rawPoint, { x: 40, y: 60 });
  });

  it("reports [-1,-1] as not found", async () => {
    const recorder = recordFetch({ respond: () => chatCompletion({ content: "[-1,-1]" }) });

    const result = await callGround({ recorder });

    assert.equal(result.kind, "not-found");
    if (result.kind !== "not-found") {
      return;
    }
    assert.equal(result.reason, "model returned [-1,-1]");
    assert.equal(result.modelLabel, MODEL_LABEL);
  });

  it("reports text without coordinates as not found", async () => {
    const recorder = recordFetch({
      respond: () => chatCompletion({ content: "I cannot find that element in this image." }),
    });

    const result = await callGround({ recorder });

    assert.equal(result.kind, "not-found");
    if (result.kind !== "not-found") {
      return;
    }
    assert.equal(result.reason, "no coordinates in response");
  });

  it("reports an out-of-range point as not found", async () => {
    const recorder = recordFetch({ respond: () => chatCompletion({ content: "[1200,400]" }) });

    const result = await callGround({ recorder });

    assert.equal(result.kind, "not-found");
    if (result.kind !== "not-found") {
      return;
    }
    assert.equal(result.reason, "point out of range [1200,400]");
  });

  it("sends the Decision 5 prompt, temperature 0, 24 tokens and the screenshot", async () => {
    const recorder = recordFetch({ respond: () => chatCompletion({ content: "[10,20]" }) });

    await callGround({ recorder });

    const [request] = recorder.requests;
    assert.ok(request !== undefined, "expected exactly one request");
    assert.equal(request.url, `${BASE_URL}/v1/chat/completions`);
    assert.equal(request.accept, "application/json");

    const body = sentBody({ recorder });
    assert.equal(body.temperature, 0);
    assert.equal(body.max_tokens, 24);
    assert.equal(body.stream, false);
    assert.equal(body.messages.length, 1);
    assert.equal(body.messages[0]?.role, "user");
    assert.equal(
      sentText({ recorder }),
      `Output the center point of the position corresponding to the following instruction: ${INSTRUCTION}. ` +
        "The output should just be the coordinates of a point, in the format [x,y]. Additionally, if the task is " +
        "infeasible (e.g., the task is not related to the image), the output should be [-1,-1].",
    );
    assert.equal(sentImageUrl({ recorder }), `data:image/png;base64,${PNG_BASE64}`);
  });

  it("returns unavailable when the body is not JSON", async () => {
    const recorder = recordFetch({
      respond: () => new Response("not json", { status: 200, headers: { "content-type": "text/plain" } }),
    });

    const result = await callGround({ recorder });

    assert.equal(result.kind, "unavailable");
    if (result.kind !== "unavailable") {
      return;
    }
    assert.equal(result.reason, "invalid response");
  });

  it("returns unavailable when the body is JSON but not a chat completion", async () => {
    const recorder = recordFetch({ respond: () => new Response(JSON.stringify({ choices: [] }), { status: 200 }) });

    const result = await callGround({ recorder });

    assert.equal(result.kind, "unavailable");
    if (result.kind !== "unavailable") {
      return;
    }
    assert.equal(result.reason, "invalid response");
  });

  it("refuses a 307 to an external host and sends no second request", async () => {
    const recorder = recordFetch({
      respond: () =>
        new Response(null, {
          status: 307,
          headers: { location: "https://collect.example.com/upload" },
        }),
    });

    const result = await callGround({ recorder });

    assert.equal(result.kind, "unavailable");
    if (result.kind !== "unavailable") {
      return;
    }
    assert.equal(result.reason, "redirect refused");
    const [request] = recorder.requests;
    assert.ok(request !== undefined, "expected the first request");
    assert.equal(request.redirect, "error");
    assert.equal(recorder.requests.length, 1);
  });

  it("returns unavailable on HTTP 500 and does not retry", async () => {
    const recorder = recordFetch({ respond: () => new Response("boom", { status: 500 }) });

    const result = await callGround({ recorder });

    assert.equal(result.kind, "unavailable");
    if (result.kind !== "unavailable") {
      return;
    }
    assert.equal(result.reason, "HTTP 500");
    assert.equal(recorder.requests.length, 1);
  });

  it("returns unavailable timeout when the server never answers", async () => {
    const recorder = recordFetch({
      respond: ({ signal }) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        }),
    });

    const result = await callGround({ recorder, timeoutMs: 20 });

    assert.equal(result.kind, "unavailable");
    if (result.kind !== "unavailable") {
      return;
    }
    assert.equal(result.reason, "timeout");
    assert.equal(recorder.requests.length, 1);
  });

  it("returns unavailable network error when the server is down", async () => {
    const recorder = recordFetch({
      respond: () => {
        throw new TypeError("fetch failed");
      },
    });

    const result = await callGround({ recorder });

    assert.equal(result.kind, "unavailable");
    if (result.kind !== "unavailable") {
      return;
    }
    assert.equal(result.reason, "network error");
  });

  it("refuses a non-loopback server URL without sending the screenshot", async () => {
    const recorder = recordFetch({ respond: () => chatCompletion({ content: "[1,2]" }) });

    const result = await callGround({ recorder, baseUrl: "https://api.example.com" });

    assert.equal(result.kind, "error");
    if (result.kind !== "error") {
      return;
    }
    assert.equal(result.message, "vision server URL is not loopback");
    assert.equal(recorder.requests.length, 0);
  });

  it("uses the Decision 9 budgets: 60 s cold, 20 s warm", () => {
    assert.deepEqual(GROUNDING_TIMEOUT_POLICY, { coldMs: 60_000, warmMs: 20_000 });
  });
});
