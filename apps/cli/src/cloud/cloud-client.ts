import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import {
  CloudErrorSchema,
  LatestRunSchema,
  ModelChatResponseSchema,
  OverQuotaErrorSchema,
  RunDetailSchema,
  RunGrantSchema,
  UploadCompleteSchema,
  UploadReceiptSchema,
  UsageSummarySchema,
} from "@sentra/contracts";
import type {
  CloudModelChatRequest,
  CloudRunId,
  GithubIdentity,
  LatestRun,
  LocalRunId,
  ModelChatResponse,
  OverQuotaError,
  RunDetail,
  RunGrant,
  RunStartRequest,
  UploadArea,
  UploadComplete,
  UploadManifest,
  UploadReceipt,
  UsageSummary,
} from "@sentra/contracts";
import type { OidcTokenSource } from "./oidc-token";

/**
 * The CLI side of Sentra Cloud: start a run, upload its files, complete it, read the latest run of
 * a pull request, read the usage summary and call the model proxy. The token comes from the GitHub
 * Actions OIDC source; the only other credential path is a dev identity for local end-to-end
 * checks against a cloud started with `SENTRA_CLOUD_DEV_AUTH`.
 *
 * Expected failures are returned, never thrown: callers branch on `kind`.
 */

const DEV_IDENTITY_WARNING =
  "[sentra] using a dev identity: only works against a cloud started with SENTRA_CLOUD_DEV_AUTH";

/** Upload and completion are idempotent server-side, so a transient failure is worth three more tries. */
const RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000];

const STRUCTURED_EXTENSIONS: ReadonlySet<string> = new Set([".json", ".jsonl", ".md"]);
const SCREENSHOT_EXTENSIONS: ReadonlySet<string> = new Set([".png", ".jpg", ".jpeg", ".webp"]);

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/** A cloud call that did not succeed. `status` is 0 when the request never reached the server. */
export interface CloudClientFailure {
  kind: "failed";
  status: number;
  /** The server's snake_case error code, or a client-side one (`invalid_response`, `network_error`). */
  code: string;
  message: string;
}

export type CloudResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "over-quota"; error: OverQuotaError }
  | CloudClientFailure;

/** The part of a contract schema this module uses. Every schema in `@sentra/contracts` satisfies it. */
interface Parser<T> {
  safeParse: (input: unknown) => { success: true; data: T } | { success: false; error: { message: string } };
}

type AuthHeaderResult = { ok: true; headers: Record<string, string> } | { ok: false; failure: CloudClientFailure };

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface CloudClientConfig {
  baseUrl: string;
  tokens: OidcTokenSource;
  /** Set only by a local end-to-end check; `null` in GitHub Actions. */
  devIdentity: GithubIdentity | null;
  fetchImpl?: typeof fetch;
}

interface CloudRequest {
  method: "GET" | "POST" | "PUT";
  /** Path below `baseUrl`, with every data-carrying segment already encoded. */
  path: string;
  query?: Record<string, string>;
  /** JSON body, sent as `application/json`. */
  body?: unknown;
  /** Raw bytes, sent as `application/octet-stream`. */
  bytes?: Uint8Array<ArrayBuffer>;
  headers?: Record<string, string>;
  /** `false` for the public hosted endpoints (`/a/…`, `/api/c/…`). */
  authenticated: boolean;
}

interface SendParams<T> {
  request: CloudRequest;
  schema: Parser<T>;
  /** Contract name for the parse-failure message. Never body content. */
  label: string;
}

export interface StartRunParams {
  request: RunStartRequest;
}

export interface UploadFileParams {
  cloudRunId: CloudRunId;
  area: UploadArea;
  /** Required for the run area, `null` for artifacts. */
  localRunId: LocalRunId | null;
  /** Relative path inside the area, forward slashes. */
  path: string;
  bytes: Uint8Array;
}

export interface CompleteUploadParams {
  cloudRunId: CloudRunId;
  manifest: UploadManifest;
}

export interface LatestRunParams {
  prNumber: number;
}

export interface FetchArtifactJsonParams<T> {
  cloudRunId: CloudRunId;
  /** Artifact-area path, forward slashes. */
  path: string;
  schema: Parser<T>;
}

export interface FetchRunDetailParams {
  cloudRunId: CloudRunId;
  localRunId: LocalRunId;
}

export interface ModelChatParams {
  request: CloudModelChatRequest;
}

export class CloudClient {
  private readonly baseUrl: string;
  private readonly tokens: OidcTokenSource;
  private readonly devIdentity: GithubIdentity | null;
  private readonly fetchImpl: typeof fetch;

  constructor({ baseUrl, tokens, devIdentity, fetchImpl }: CloudClientConfig) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.tokens = tokens;
    this.devIdentity = devIdentity;
    this.fetchImpl = fetchImpl ?? fetch;
    if (devIdentity !== null) {
      console.log(DEV_IDENTITY_WARNING);
    }
  }

  async startRun({ request }: StartRunParams): Promise<CloudResult<RunGrant>> {
    return this.send({
      request: { method: "POST", path: "/v1/runs/start", body: request, authenticated: true },
      schema: RunGrantSchema,
      label: "RunGrant",
    });
  }

  async uploadFile({ cloudRunId, area, localRunId, path, bytes }: UploadFileParams): Promise<CloudResult<UploadReceipt>> {
    const query: Record<string, string> = { area, path };
    if (area === "run" && localRunId !== null) {
      query.localRunId = localRunId;
    }
    // `fetch` takes a view over a plain `ArrayBuffer`, not one over any `ArrayBufferLike`; this
    // copy is at most one upload file (`maxFileBytes`) and happens once, not per retry.
    const body = new Uint8Array(bytes);
    return this.sendWithRetry({
      request: {
        method: "PUT",
        path: `/v1/runs/${encodeURIComponent(cloudRunId)}/files`,
        query,
        bytes: body,
        headers: {
          "content-type": "application/octet-stream",
          "x-sentra-sha256": sha256Hex({ bytes: body }),
        },
        authenticated: true,
      },
      schema: UploadReceiptSchema,
      label: "UploadReceipt",
    });
  }

  async completeUpload({ cloudRunId, manifest }: CompleteUploadParams): Promise<CloudResult<UploadComplete>> {
    return this.sendWithRetry({
      request: {
        method: "POST",
        path: `/v1/runs/${encodeURIComponent(cloudRunId)}/complete`,
        body: manifest,
        authenticated: true,
      },
      schema: UploadCompleteSchema,
      label: "UploadComplete",
    });
  }

  async latestRun({ prNumber }: LatestRunParams): Promise<CloudResult<LatestRun | null>> {
    const result = await this.send({
      request: {
        method: "GET",
        path: "/v1/runs/latest",
        query: { prNumber: String(prNumber) },
        authenticated: true,
      },
      schema: LatestRunSchema,
      label: "LatestRun",
    });
    if (result.kind === "failed" && result.status === 404) {
      return { kind: "ok", data: null };
    }
    return result;
  }

  async usage(): Promise<CloudResult<UsageSummary>> {
    return this.send({
      request: { method: "GET", path: "/v1/usage", authenticated: true },
      schema: UsageSummarySchema,
      label: "UsageSummary",
    });
  }

  async modelChat({ request }: ModelChatParams): Promise<CloudResult<ModelChatResponse>> {
    return this.send({
      request: { method: "POST", path: "/v1/model/chat", body: request, authenticated: true },
      schema: ModelChatResponseSchema,
      label: "ModelChatResponse",
    });
  }

  async fetchArtifactJson<T>({ cloudRunId, path, schema }: FetchArtifactJsonParams<T>): Promise<CloudResult<T>> {
    return this.send({
      request: {
        method: "GET",
        path: `/a/${encodeURIComponent(cloudRunId)}/${encodeSegments({ path })}`,
        authenticated: false,
      },
      schema,
      label: "artifact JSON",
    });
  }

  async fetchRunDetail({ cloudRunId, localRunId }: FetchRunDetailParams): Promise<CloudResult<RunDetail>> {
    return this.send({
      request: {
        method: "GET",
        path: `/api/c/${encodeURIComponent(cloudRunId)}/runs/${encodeURIComponent(localRunId)}`,
        authenticated: false,
      },
      schema: RunDetailSchema,
      label: "RunDetail",
    });
  }

  private async authHeaders(): Promise<AuthHeaderResult> {
    if (this.devIdentity !== null) {
      return { ok: true, headers: { "x-sentra-dev-identity": JSON.stringify(this.devIdentity) } };
    }
    const token = await this.tokens.getToken();
    if (token.kind === "unavailable") {
      return {
        ok: false,
        failure: { kind: "failed", status: 0, code: "oidc_unavailable", message: token.reason },
      };
    }
    return { ok: true, headers: { authorization: `Bearer ${token.token}` } };
  }

  private async send<T>({ request, schema, label }: SendParams<T>): Promise<CloudResult<T>> {
    const headers: Record<string, string> = {
      accept: "application/json",
      ...(request.body === undefined ? {} : { "content-type": "application/json" }),
      ...request.headers,
    };
    if (request.authenticated) {
      const auth = await this.authHeaders();
      if (!auth.ok) {
        return auth.failure;
      }
      Object.assign(headers, auth.headers);
    }

    const url = new URL(`${this.baseUrl}${request.path}`);
    for (const [key, value] of Object.entries(request.query ?? {})) {
      url.searchParams.set(key, value);
    }

    const body = request.bytes ?? (request.body === undefined ? undefined : JSON.stringify(request.body));

    let response: Response;
    try {
      response = await this.fetchImpl(url, { method: request.method, headers, body });
    } catch (error) {
      return {
        kind: "failed",
        status: 0,
        code: "network_error",
        message: error instanceof Error ? error.message : "network error",
      };
    }

    if (response.status === 429) {
      const payload = await readJson({ response });
      const parsed = OverQuotaErrorSchema.safeParse(payload);
      if (!parsed.success) {
        return {
          kind: "failed",
          status: response.status,
          code: "invalid_response",
          message: "over-quota response does not match OverQuotaError",
        };
      }
      return { kind: "over-quota", error: parsed.data };
    }

    if (!response.ok) {
      return toFailure({ response });
    }

    const payload = await readJson({ response });
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      return {
        kind: "failed",
        status: response.status,
        code: "invalid_response",
        message: `response does not match ${label}`,
      };
    }
    return { kind: "ok", data: parsed.data };
  }

  private async sendWithRetry<T>({ request, schema, label }: SendParams<T>): Promise<CloudResult<T>> {
    let result = await this.send({ request, schema, label });
    for (const delayMs of RETRY_DELAYS_MS) {
      if (!isTransient({ result })) {
        return result;
      }
      await delay({ ms: delayMs });
      result = await this.send({ request, schema, label });
    }
    return result;
  }
}

/** Network errors and 5xx are worth another try; a missing OIDC token is not (it will not appear). */
function isTransient({ result }: { result: CloudResult<unknown> }): boolean {
  if (result.kind !== "failed") {
    return false;
  }
  return result.status === 0 ? result.code === "network_error" : result.status >= 500;
}

async function toFailure({ response }: { response: Response }): Promise<CloudClientFailure> {
  const payload = await readJson({ response });
  const parsed = CloudErrorSchema.safeParse(payload);
  if (parsed.success) {
    return {
      kind: "failed",
      status: response.status,
      code: parsed.data.error,
      message: parsed.data.message ?? `HTTP ${response.status}`,
    };
  }
  return { kind: "failed", status: response.status, code: "http_error", message: `HTTP ${response.status}` };
}

/** Parsed JSON, or `undefined` when the body is empty or not JSON. */
async function readJson({ response }: { response: Response }): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return undefined;
  }
  if (text.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function delay({ ms }: { ms: number }): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function sha256Hex({ bytes }: { bytes: Uint8Array }): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function encodeSegments({ path }: { path: string }): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

// ---------------------------------------------------------------------------
// Upload collection
// ---------------------------------------------------------------------------

export interface UploadLimits {
  maxFileBytes: number;
  maxTotalBytes: number;
  maxFiles: number;
}

export interface CollectUploadFilesParams {
  runFolder: string;
  artifactsDir: string;
  limits: UploadLimits;
  /** Execution keys of failed scenarios (findings FAIL rows); their screenshots go before the rest. */
  failedKeys?: readonly string[];
}

export type UploadSkipReason = "max-total-bytes" | "max-files";

export interface UploadCollection {
  /** Honest receipts: path relative to its area root, forward slashes, size and SHA-256 of the bytes. */
  files: UploadReceipt[];
  totalBytes: number;
  /** Files not added because the total-byte or file-count limit stopped the collection. */
  skippedCount: number;
  skipReason: UploadSkipReason | null;
  /** Files left out because one file alone is over `limits.maxFileBytes`. */
  oversizedCount: number;
}

interface AreaRoot {
  area: UploadArea;
  root: string;
}

interface UploadCandidate {
  area: UploadArea;
  absolutePath: string;
  path: string;
  bytes: number;
  /** 0 = JSON, JSONL and MD; 1 = screenshot of a failed execution; 2 = everything else. */
  group: number;
}

/**
 * Lists what an upload would carry: the run folder as the run area and the artifacts folder as the
 * artifact area, both with their own root. Structured files go first so a truncated upload still
 * gives the cloud a readable run; failed screenshots come next. The collection stops at the first
 * file that would pass `maxTotalBytes` or `maxFiles`.
 */
export function collectUploadFiles({ runFolder, artifactsDir, limits, failedKeys = [] }: CollectUploadFilesParams): UploadCollection {
  const areas: readonly AreaRoot[] = [
    { area: "run", root: runFolder },
    { area: "artifact", root: artifactsDir },
  ];
  const candidates: UploadCandidate[] = [];
  let oversizedCount = 0;

  for (const { area, root } of areas) {
    for (const absolutePath of listFiles({ root })) {
      const bytes = statSync(absolutePath).size;
      if (bytes > limits.maxFileBytes) {
        oversizedCount += 1;
        continue;
      }
      const path = relative(root, absolutePath).split(sep).join("/");
      candidates.push({ area, absolutePath, path, bytes, group: groupOf({ path, failedKeys }) });
    }
  }

  candidates.sort(
    (left, right) =>
      left.group - right.group ||
      areaOrder({ area: left.area }) - areaOrder({ area: right.area }) ||
      left.path.localeCompare(right.path),
  );

  const files: UploadReceipt[] = [];
  let totalBytes = 0;
  let skippedCount = 0;
  let skipReason: UploadSkipReason | null = null;

  for (const [index, candidate] of candidates.entries()) {
    if (files.length + 1 > limits.maxFiles) {
      skippedCount = candidates.length - index;
      skipReason = "max-files";
      break;
    }
    if (totalBytes + candidate.bytes > limits.maxTotalBytes) {
      skippedCount = candidates.length - index;
      skipReason = "max-total-bytes";
      break;
    }
    files.push({
      area: candidate.area,
      path: candidate.path,
      bytes: candidate.bytes,
      sha256: createHash("sha256").update(readFileSync(candidate.absolutePath)).digest("hex"),
    });
    totalBytes += candidate.bytes;
  }

  return { files, totalBytes, skippedCount, skipReason, oversizedCount };
}

function groupOf({ path, failedKeys }: { path: string; failedKeys: readonly string[] }): number {
  const extension = extname(path).toLowerCase();
  if (STRUCTURED_EXTENSIONS.has(extension)) {
    return 0;
  }
  if (SCREENSHOT_EXTENSIONS.has(extension) && failedKeys.some((key) => key.length > 0 && path.includes(key))) {
    return 1;
  }
  return 2;
}

function areaOrder({ area }: { area: UploadArea }): number {
  return area === "run" ? 0 : 1;
}

/** Every regular file below `root`. Symlinks are skipped so nothing outside the tree is uploaded. */
function listFiles({ root }: { root: string }): string[] {
  if (!existsSync(root)) {
    return [];
  }
  const files: string[] = [];
  const pending: string[] = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    if (directory === undefined) {
      continue;
    }
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolutePath = join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(absolutePath);
      } else if (entry.isFile()) {
        files.push(absolutePath);
      }
    }
  }
  return files;
}
