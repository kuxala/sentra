import type { Point, Viewport } from "@sentra/contracts";

/**
 * Grounding client for the local UI-Venus server. One call = one screenshot, one instruction,
 * one request to `llama-server`'s OpenAI-compatible endpoint. No retries here: the caller owns
 * the one-attempt-per-step budget (index.md Decisions 6 and 9).
 *
 * The prompt, the 0-1000 coordinate scale and the `[-1,-1]` sentinel are fixed by Decision 5.
 * Model output is untrusted text: it is only ever scanned for the first `[x,y]` with a
 * non-numeric regex match, never evaluated, executed or passed to a shell.
 *
 * Redirects are refused, so no 3xx can forward the screenshot and prompt off the machine.
 * This client adds no limiter: the runner issues one vision call at a time (Decision 9 allows
 * at most one attempt per step), so `llama-server` never sees two requests from us at once.
 */

/** Decision 5 prompt, index.md. `{instruction}` is interpolated verbatim between the two parts. */
const PROMPT_PREFIX =
  "Output the center point of the position corresponding to the following instruction: ";
const PROMPT_SUFFIX =
  ". The output should just be the coordinates of a point, in the format [x,y]. Additionally, if the task is infeasible (e.g., the task is not related to the image), the output should be [-1,-1].";

/** Decision 5: no sampling and a hard cap, so a runaway completion cannot cost more than 24 tokens. */
const MAX_OUTPUT_TOKENS = 24;
const TEMPERATURE = 0;

/** Hosts the vision server may listen on. A screenshot never leaves the machine. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** First `[x,y]` in arbitrary model text; the leading bracket must be a literal one. */
const POINT_PATTERN = /\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]/;

/** Which Decision 9 budget applies to one call. */
export type GroundingBudget = "cold" | "warm";

export interface GroundingTimeoutPolicy {
  /** First call of a run: `llama-server` loads the model on demand, so the budget is larger. */
  coldMs: number;
  /** Once the server has answered at least once. */
  warmMs: number;
}

/** Decision 9: 60 s on CPU for a cold call, 20 s after warm-up. */
export const GROUNDING_TIMEOUT_POLICY: GroundingTimeoutPolicy = {
  coldMs: 60_000,
  warmMs: 20_000,
};

/** Center point on the model's 0-1000 scale, exactly as parsed, before mapping to CSS pixels. */
export interface NormalizedPoint {
  x: number;
  y: number;
}

interface GroundingResultBase {
  /** Wall time of this call, including the request, in milliseconds. */
  durationMs: number;
  /** The model release the caller asked for; recorded in the step log. */
  modelLabel: string;
}

/** The model located the instruction. */
export interface GroundingFound extends GroundingResultBase {
  kind: "found";
  /** Center point in CSS pixels of the viewport the screenshot was taken at. */
  point: Point;
  /** The model's own 0-1000 coordinates. */
  rawPoint: NormalizedPoint;
}

/** The model answered, but found nothing usable. `reason` is a short human-readable line. */
export interface GroundingNotFound extends GroundingResultBase {
  kind: "not-found";
  reason: string;
}

/** The model could not be asked: server down, HTTP error, unreadable answer or timeout. */
export interface GroundingUnavailable extends GroundingResultBase {
  kind: "unavailable";
  reason: string;
}

/** A caller mistake or an unexpected failure, never a model decision. */
export interface GroundingError extends GroundingResultBase {
  kind: "error";
  message: string;
}

export type GroundingResult = GroundingFound | GroundingNotFound | GroundingUnavailable | GroundingError;

export interface GroundingRequest {
  /** The viewport screenshot as PNG bytes; the caller has already resized and cropped it. */
  screenshot: Uint8Array;
  /** CSS pixel size of the viewport the screenshot was taken at. */
  viewport: Viewport;
  /** Plain-English description of the element to click. */
  instruction: string;
  /** Server root, for example `http://127.0.0.1:18080`; `/v1/chat/completions` is appended. */
  baseUrl: string;
  /** Model release shown in logs and the step log, for example "UI-Venus-1.5-2B Q4_K_M". */
  modelLabel: string;
  /** Which Decision 9 budget applies: `cold` for the first call of a run, `warm` afterwards. */
  budget: GroundingBudget;
  /** Overrides the budget for one call; used by tests and by callers that measure their own. */
  timeoutMs?: number;
  /** Injected for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

interface GroundingImagePart {
  type: "image_url";
  image_url: { url: string };
}

interface GroundingTextPart {
  type: "text";
  text: string;
}

interface GroundingMessage {
  role: "user";
  content: Array<GroundingImagePart | GroundingTextPart>;
}

interface GroundingChatBody {
  messages: GroundingMessage[];
  temperature: number;
  max_tokens: number;
  stream: false;
}

/**
 * Sends the Decision 5 prompt with the screenshot and returns where to click.
 * Resolves for every expected failure; it only rejects if the process itself is broken.
 */
export async function groundOnScreenshot({
  screenshot,
  viewport,
  instruction,
  baseUrl,
  modelLabel,
  budget,
  timeoutMs,
  fetchImpl,
}: GroundingRequest): Promise<GroundingResult> {
  const startedAt = performance.now();
  const base = (): GroundingResultBase => ({
    durationMs: Math.round(performance.now() - startedAt),
    modelLabel,
  });

  if (!isLoopbackUrl({ url: baseUrl })) {
    return { kind: "error", message: "vision server URL is not loopback", ...base() };
  }

  const signal = AbortSignal.timeout(timeoutMs ?? timeoutForBudget(budget));
  const body = buildChatBody({ screenshot, instruction });

  let response: Response;
  try {
    response = await (fetchImpl ?? fetch)(`${baseUrl.replace(/\/+$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      // A 307/308 would re-send the screenshot and prompt to whatever host the server names.
      redirect: "error",
      signal,
    });
  } catch (error) {
    return {
      kind: "unavailable",
      reason: requestFailureReason({ error, signal }),
      ...base(),
    };
  }

  if (response.status >= 300 && response.status < 400) {
    await discardBody({ response });
    return { kind: "unavailable", reason: "redirect refused", ...base() };
  }

  if (!response.ok) {
    await discardBody({ response });
    return { kind: "unavailable", reason: `HTTP ${response.status}`, ...base() };
  }

  let content: string | null;
  try {
    content = completionContent({ payload: (await response.json()) as unknown });
  } catch {
    return {
      kind: "unavailable",
      reason: signal.aborted ? "timeout" : "invalid response",
      ...base(),
    };
  }
  if (content === null) {
    return { kind: "unavailable", reason: "invalid response", ...base() };
  }

  const rawPoint = parseFirstPoint({ text: content });
  if (rawPoint === null) {
    return { kind: "not-found", reason: "no coordinates in response", ...base() };
  }
  if (rawPoint.x === -1 && rawPoint.y === -1) {
    return { kind: "not-found", reason: "model returned [-1,-1]", ...base() };
  }
  if (rawPoint.x < 0 || rawPoint.y < 0 || rawPoint.x > 1000 || rawPoint.y > 1000) {
    return {
      kind: "not-found",
      reason: `point out of range [${rawPoint.x},${rawPoint.y}]`,
      ...base(),
    };
  }

  return {
    kind: "found",
    point: {
      x: (rawPoint.x / 1000) * viewport.width,
      y: (rawPoint.y / 1000) * viewport.height,
    },
    rawPoint,
    ...base(),
  };
}

function timeoutForBudget(budget: GroundingBudget): number {
  return budget === "cold" ? GROUNDING_TIMEOUT_POLICY.coldMs : GROUNDING_TIMEOUT_POLICY.warmMs;
}

/** One short line for a call that never produced an answer. */
function requestFailureReason({ error, signal }: { error: unknown; signal: AbortSignal }): string {
  if (signal.aborted) {
    return "timeout";
  }
  return isRedirectFailure({ error }) ? "redirect refused" : "network error";
}

/** `redirect: "error"` rejects with a TypeError whose cause names the redirect instead of following it. */
function isRedirectFailure({ error }: { error: unknown }): boolean {
  if (!(error instanceof TypeError)) {
    return false;
  }
  const cause: unknown = error.cause;
  return cause instanceof Error && /redirect/i.test(cause.message);
}

function isLoopbackUrl({ url }: { url: string }): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname);
}

/** Image first, then the prompt, matching how the eval sent it (~/dev/personal/sentra-ml/step4_gui_venus/pod_eval.py). */
function buildChatBody({
  screenshot,
  instruction,
}: {
  screenshot: Uint8Array;
  instruction: string;
}): GroundingChatBody {
  return {
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${Buffer.from(screenshot).toString("base64")}` },
          },
          { type: "text", text: `${PROMPT_PREFIX}${instruction}${PROMPT_SUFFIX}` },
        ],
      },
    ],
    temperature: TEMPERATURE,
    max_tokens: MAX_OUTPUT_TOKENS,
    stream: false,
  };
}

/** The assistant text of a chat completion, or null when the envelope is not what we expect. */
function completionContent({ payload }: { payload: unknown }): string | null {
  const root = asRecord({ value: payload });
  const choices = root?.choices;
  if (!Array.isArray(choices)) {
    return null;
  }
  const firstChoice = asRecord({ value: choices[0] });
  const message = asRecord({ value: firstChoice?.message });
  return typeof message?.content === "string" ? message.content : null;
}

function asRecord({ value }: { value: unknown }): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** First `[x,y]` only; everything else in the completion is ignored. */
function parseFirstPoint({ text }: { text: string }): NormalizedPoint | null {
  const match = POINT_PATTERN.exec(text);
  if (match === null) {
    return null;
  }
  const [, rawX, rawY] = match;
  if (rawX === undefined || rawY === undefined) {
    return null;
  }
  return { x: Number(rawX), y: Number(rawY) };
}

async function discardBody({ response }: { response: Response }): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The connection is already gone; nothing left to release.
  }
}
