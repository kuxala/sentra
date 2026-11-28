import {
  CloudFilePathSchema,
  LocalRunIdSchema,
  RunStartRequestSchema,
  UploadAreaSchema,
  UploadManifestSchema,
} from "@sentra/contracts";
import type {
  CloudError,
  CloudFilePath,
  LocalRunId,
  OverQuotaError,
  RunGrant,
  UploadArea,
  UploadManifest,
  UploadReceipt,
  UsageSummary,
} from "@sentra/contracts";
import { Hono } from "hono";
import type { Context } from "hono";
import type { CloudEnv } from "../auth/auth.middleware";
import type { CloudRunError, CloudRunErrorCode, CloudRunService } from "./cloud-run.service";

/**
 * HTTP layer of the authenticated run endpoints. Routes are relative to the mount point `/v1`;
 * P21 mounts this behind `createAuthMiddleware`, so every handler can read `identity`.
 *
 * `maxBodyBytes` is the per-file upload limit (`plans.uploadLimits.maxFileBytes`). It is checked
 * against `content-length` before the body is read; the service enforces the limit again on the
 * bytes it actually received.
 */

export interface CreateCloudRunControllerParams {
  service: CloudRunService;
  maxBodyBytes: number;
}

/** Every status this controller answers with. */
type CloudRunStatus = 200 | 400 | 404 | 409 | 413 | 429;

interface RequestLogFields {
  method: string;
  /** Route template of the controller, without the `/v1` mount prefix. */
  route: string;
  cloudRunId: string | null;
  repository: string;
}

interface RequestLogParams extends RequestLogFields {
  status: CloudRunStatus;
}

interface RespondParams<Value> {
  context: Context<CloudEnv>;
  log: RequestLogFields;
  status: CloudRunStatus;
  body: Value;
}

interface ErrorBodyParams {
  error: CloudRunError;
}

interface IssuesParams {
  issues: readonly { message: string }[];
}

interface RawValueParams {
  raw: string | undefined;
}

type ParsedLocalRunId = { status: "ok"; value: LocalRunId | null } | { status: "invalid" };
type ParsedPrNumber = { status: "ok"; value: number | null } | { status: "invalid" };

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const PR_NUMBER_PATTERN = /^[1-9][0-9]*$/;

export function createCloudRunController({
  service,
  maxBodyBytes,
}: CreateCloudRunControllerParams): Hono<CloudEnv> {
  const controller = new Hono<CloudEnv>();

  controller.post("/runs/start", async (c) => {
    const identity = c.get("identity");
    const log: RequestLogFields = {
      method: "POST",
      route: "/runs/start",
      cloudRunId: null,
      repository: identity.repository,
    };

    const body: unknown = await c.req.json().catch(() => null);
    const parsed = RunStartRequestSchema.safeParse(body);
    if (!parsed.success) {
      return respondJson({
        context: c,
        log,
        status: 400,
        body: invalidRequest({ issues: parsed.error.issues }),
      });
    }

    const result = await service.start({ identity, request: parsed.data });
    if (result.status === "over-quota") {
      const body: OverQuotaError = {
        error: "over_quota",
        quota: result.quota,
        message: result.message,
        usage: result.usage,
      };
      return respondJson({ context: c, log, status: 429, body });
    }

    const grant: RunGrant = result.grant;
    return respondJson({
      context: c,
      log: { ...log, cloudRunId: grant.cloudRunId },
      status: 200,
      body: grant,
    });
  });

  controller.put("/runs/:cloudRunId/files", async (c) => {
    const identity = c.get("identity");
    const cloudRunId = c.req.param("cloudRunId");
    const log: RequestLogFields = {
      method: "PUT",
      route: "/runs/:cloudRunId/files",
      cloudRunId,
      repository: identity.repository,
    };

    const location = parseUploadLocation({
      area: c.req.query("area"),
      path: c.req.query("path"),
      localRunIdRaw: c.req.query("localRunId"),
      declaredSha256: c.req.header("x-sentra-sha256"),
    });
    if (location.status === "invalid") {
      return respondJson({
        context: c,
        log,
        status: 400,
        body: { error: "invalid_request", message: location.message } satisfies CloudError,
      });
    }

    const declaredLength = parseContentLength({ raw: c.req.header("content-length") });
    if (declaredLength !== null && declaredLength > maxBodyBytes) {
      return respondJson({
        context: c,
        log,
        status: 413,
        body: { error: "file_too_large", message: `File exceeds ${maxBodyBytes} bytes.` } satisfies CloudError,
      });
    }

    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const result = await service.putFile({
      identity,
      cloudRunId,
      area: location.area,
      localRunId: location.localRunId,
      path: location.path,
      bytes,
      declaredSha256: location.sha256,
    });
    if (result.status === "error") {
      return respondError({ context: c, log, error: result });
    }

    const receipt: UploadReceipt = result.receipt;
    return respondJson({ context: c, log, status: 200, body: receipt });
  });

  controller.post("/runs/:cloudRunId/complete", async (c) => {
    const identity = c.get("identity");
    const cloudRunId = c.req.param("cloudRunId");
    const log: RequestLogFields = {
      method: "POST",
      route: "/runs/:cloudRunId/complete",
      cloudRunId,
      repository: identity.repository,
    };

    const body: unknown = await c.req.json().catch(() => null);
    const parsed = UploadManifestSchema.safeParse(body);
    if (!parsed.success) {
      return respondJson({
        context: c,
        log,
        status: 400,
        body: invalidRequest({ issues: parsed.error.issues }),
      });
    }

    const manifest: UploadManifest = parsed.data;
    const result = await service.complete({ identity, cloudRunId, manifest });
    if (result.status === "error") {
      return respondError({ context: c, log, error: result });
    }
    return respondJson({ context: c, log, status: 200, body: result.complete });
  });

  controller.get("/runs/latest", async (c) => {
    const identity = c.get("identity");
    const log: RequestLogFields = {
      method: "GET",
      route: "/runs/latest",
      cloudRunId: null,
      repository: identity.repository,
    };

    const parsed = parsePrNumber({ raw: c.req.query("prNumber") });
    if (parsed.status === "invalid") {
      return respondJson({
        context: c,
        log,
        status: 400,
        body: { error: "invalid_request", message: "prNumber must be a positive integer." } satisfies CloudError,
      });
    }

    const latest = await service.latest({ identity, prNumber: parsed.value });
    if (latest === null) {
      return respondJson({
        context: c,
        log,
        status: 404,
        body: { error: "no_run", message: "No ready run for this repository and pull request." } satisfies CloudError,
      });
    }
    return respondJson({ context: c, log: { ...log, cloudRunId: latest.cloudRunId }, status: 200, body: latest });
  });

  controller.get("/usage", async (c) => {
    const identity = c.get("identity");
    const log: RequestLogFields = {
      method: "GET",
      route: "/usage",
      cloudRunId: null,
      repository: identity.repository,
    };
    const usage: UsageSummary = await service.usageSummary({ identity });
    return respondJson({ context: c, log, status: 200, body: usage });
  });

  return controller;
}

function respondError({ context, log, error }: ErrorRespondParams): Response {
  return respondJson({ context, log, status: statusFor({ code: error.code }), body: errorBody({ error }) });
}

function respondJson<Value extends {}>({ context, log, status, body }: RespondParams<Value>): Response {
  logRequest({ ...log, status });
  return context.json(body, status);
}

/** One line per request: method, route template, cloud run id, repository and status. Never a body or a token. */
function logRequest({ method, route, cloudRunId, repository, status }: RequestLogParams): void {
  console.info(`[cloud] ${method} ${route} ${status} run=${cloudRunId ?? "-"} repository=${repository}`);
}

function statusFor({ code }: ErrorCodeLookupParams): CloudRunStatus {
  switch (code) {
    case "run_not_found":
      return 404;
    // Another repository's run answers exactly like an unknown id, so an id is not an oracle.
    case "forbidden_repository":
      return 404;
    case "run_not_uploading":
      return 409;
    case "file_too_large":
      return 413;
    case "upload_too_large":
      return 413;
    case "invalid_request":
    case "checksum_mismatch":
    case "manifest_mismatch":
    case "run_json_missing":
    case "unsafe_path":
    case "path_conflict":
      return 400;
  }
}

function errorBody({ error }: ErrorBodyParams): CloudError {
  return {
    error: error.code === "forbidden_repository" ? "run_not_found" : error.code,
    message: error.message,
  };
}

function invalidRequest({ issues }: IssuesParams): CloudError {
  const detail = issues.map((issue) => issue.message).join("; ");
  return { error: "invalid_request", message: detail.length > 0 ? detail : "Request body is not valid." };
}

interface ErrorRespondParams {
  context: Context<CloudEnv>;
  log: RequestLogFields;
  error: CloudRunError;
}

interface ErrorCodeLookupParams {
  code: CloudRunErrorCode;
}

interface UploadLocationParams {
  area: string | undefined;
  path: string | undefined;
  localRunIdRaw: string | undefined;
  declaredSha256: string | undefined;
}

type ParsedUploadLocation =
  | { status: "ok"; area: UploadArea; path: CloudFilePath; localRunId: LocalRunId | null; sha256: string }
  | { status: "invalid"; message: string };

function parseUploadLocation({
  area,
  path,
  localRunIdRaw,
  declaredSha256,
}: UploadLocationParams): ParsedUploadLocation {
  const parsedArea = UploadAreaSchema.safeParse(area);
  if (!parsedArea.success) {
    return { status: "invalid", message: "area must be run or artifact." };
  }
  const parsedPath = CloudFilePathSchema.safeParse(path);
  if (!parsedPath.success) {
    return { status: "invalid", message: "path must be a safe relative path." };
  }
  const localRunId = parseLocalRunId({ raw: localRunIdRaw });
  if (localRunId.status === "invalid") {
    return { status: "invalid", message: "localRunId is not a valid run folder name." };
  }
  if (declaredSha256 === undefined || !SHA256_PATTERN.test(declaredSha256)) {
    return { status: "invalid", message: "x-sentra-sha256 must be 64 lowercase hex characters." };
  }
  if (parsedArea.data === "run" && localRunId.value === null) {
    return { status: "invalid", message: "localRunId is required when area is run." };
  }
  if (parsedArea.data === "artifact" && localRunId.value !== null) {
    return { status: "invalid", message: "localRunId must be absent when area is artifact." };
  }
  return {
    status: "ok",
    area: parsedArea.data,
    path: parsedPath.data,
    localRunId: localRunId.value,
    sha256: declaredSha256,
  };
}

function parseLocalRunId({ raw }: RawValueParams): ParsedLocalRunId {
  if (raw === undefined || raw.length === 0) {
    return { status: "ok", value: null };
  }
  const parsed = LocalRunIdSchema.safeParse(raw);
  return parsed.success ? { status: "ok", value: parsed.data } : { status: "invalid" };
}

function parsePrNumber({ raw }: RawValueParams): ParsedPrNumber {
  if (raw === undefined || raw.length === 0) {
    return { status: "ok", value: null };
  }
  if (!PR_NUMBER_PATTERN.test(raw)) {
    return { status: "invalid" };
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? { status: "ok", value } : { status: "invalid" };
}

function parseContentLength({ raw }: RawValueParams): number | null {
  if (raw === undefined) {
    return null;
  }
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}
