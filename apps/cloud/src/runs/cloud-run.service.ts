import { CloudRunIdSchema, LocalRunIdSchema, UploadAreaSchema } from "@sentra/contracts";
import type {
  CloudFilePath,
  CloudRunId,
  CloudRunMeta,
  GithubIdentity,
  LatestRun,
  LocalRunId,
  PlanLimits,
  PlansConfig,
  RunGrant,
  RunStartRequest,
  UploadArea,
  UploadComplete,
  UploadManifest,
  UploadReceipt,
  UsageSummary,
} from "@sentra/contracts";
import type { RunStorage } from "../storage/run-storage";
import type { RunQuotaKind, StartRunResult, UsageService } from "../usage/usage.service";

/**
 * Logic of the authenticated `/v1` run endpoints: grant, upload, complete, latest and usage.
 * No HTTP types here: the controller parses requests and picks status codes, this class decides
 * what is allowed and talks to storage and the usage meter.
 *
 * Identity comes from the verified GitHub Actions token only. Every read and write of a cloud run
 * is scoped by `identity.repositoryId`; another repository's run is reported as `forbidden_repository`
 * (the controller answers 404, so an id is never an oracle).
 */

export interface CloudRunServiceParams {
  storage: RunStorage;
  usage: UsageService;
  plans: PlansConfig;
  /** Absolute http(s) URL without a trailing slash. */
  publicUrl: string;
  /** True when the server has a model key configured; the proxy itself is P20. */
  aiConfigured: boolean;
  now: () => Date;
  /** 12 random bytes as lowercase hex. Injected so tests are deterministic. */
  randomId: () => string;
}

export interface StartRunParams {
  identity: GithubIdentity;
  request: RunStartRequest;
}

export interface PutFileParams {
  identity: GithubIdentity;
  cloudRunId: CloudRunId;
  area: UploadArea;
  /** Required when `area` is `run`, null when it is `artifact`. */
  localRunId: LocalRunId | null;
  path: CloudFilePath;
  bytes: Uint8Array;
  /** Lowercase SHA-256 the client computed before sending the bytes. */
  declaredSha256: string;
}

export interface CompleteRunParams {
  identity: GithubIdentity;
  cloudRunId: CloudRunId;
  manifest: UploadManifest;
}

export interface LatestRunParams {
  identity: GithubIdentity;
  prNumber: number | null;
}

export interface UsageSummaryParams {
  identity: GithubIdentity;
}

/** Stable error codes of the run endpoints. The controller maps each one to a status. */
export type CloudRunErrorCode =
  | "invalid_request"
  | "run_not_found"
  | "forbidden_repository"
  | "run_not_uploading"
  | "file_too_large"
  | "upload_too_large"
  | "checksum_mismatch"
  | "manifest_mismatch"
  | "run_json_missing"
  | "unsafe_path"
  | "path_conflict";

export interface CloudRunError {
  status: "error";
  code: CloudRunErrorCode;
  message: string;
}

export type StartCloudRunResult =
  | { status: "granted"; grant: RunGrant }
  | { status: "over-quota"; quota: RunQuotaKind; message: string; usage: UsageSummary };

export type PutFileResult = { status: "ok"; receipt: UploadReceipt } | CloudRunError;

export type CompleteRunResult = { status: "ok"; complete: UploadComplete } | CloudRunError;

interface ErrorParams {
  code: CloudRunErrorCode;
  message: string;
}

interface FindOwnedRunParams {
  identity: GithubIdentity;
  cloudRunId: CloudRunId;
}

type FindOwnedRunResult = { status: "found"; meta: CloudRunMeta } | CloudRunError;

interface ResolveAiParams {
  identity: GithubIdentity;
  wantsAi: boolean;
}

interface GrantedAi {
  allowed: boolean;
  reason: string | null;
}

interface BuildGrantParams {
  meta: CloudRunMeta;
  limits: PlanLimits;
  request: RunStartRequest;
  usage: UsageSummary;
  ai: GrantedAi;
}

interface CompleteFromParams {
  meta: CloudRunMeta;
  manifest: UploadManifest;
}

interface VerifyManifestParams {
  manifest: UploadManifest;
  receipts: UploadReceipt[];
}

type VerifyManifestResult = { status: "ok"; totalBytes: number } | CloudRunError;

interface TotalOfParams {
  receipts: UploadReceipt[];
}

interface UploadFitsParams {
  receipts: UploadReceipt[];
  bytes: number;
  limits: PlansConfig["uploadLimits"];
}

type UploadFitsResult = { status: "fits" } | CloudRunError;

interface StorageErrorParams {
  error: unknown;
}

interface ErrnoParams {
  error: unknown;
  codes: readonly string[];
}

interface ArtifactUrlParams {
  cloudRunId: CloudRunId;
  path: CloudFilePath;
}

interface RemoveRunAreaFilesParams {
  cloudRunId: CloudRunId;
  localRunId: LocalRunId;
}

interface UploadLocationCheckParams {
  area: UploadArea;
  localRunId: LocalRunId | null;
}

interface ReceiptKeyParams {
  area: UploadArea;
  path: CloudFilePath;
}

interface ErrorCodeParams {
  error: unknown;
  code: string;
}

const MS_PER_DAY = 86_400_000;
const RUN_JSON_PATH = "run.json";

export class CloudRunService {
  private readonly storage: RunStorage;
  private readonly usage: UsageService;
  private readonly plans: PlansConfig;
  private readonly publicUrl: string;
  private readonly aiConfigured: boolean;
  private readonly now: () => Date;
  private readonly randomId: () => string;

  constructor({ storage, usage, plans, publicUrl, aiConfigured, now, randomId }: CloudRunServiceParams) {
    this.storage = storage;
    this.usage = usage;
    this.plans = plans;
    this.publicUrl = publicUrl;
    this.aiConfigured = aiConfigured;
    this.now = now;
    this.randomId = randomId;
  }

  async start({ identity, request }: StartRunParams): Promise<StartCloudRunResult> {
    // The idempotency lookup must precede `usage.startRun`: a repeated workflow attempt of the
    // same trigger is the same run and must not be counted twice.
    const existingId = await this.storage.findByIdempotencyKey({
      repositoryId: identity.repositoryId,
      idempotencyKey: request.idempotencyKey,
    });
    if (existingId !== null) {
      const existing = await this.storage.readMeta({ cloudRunId: existingId });
      if (existing !== null && existing.repositoryId === identity.repositoryId) {
        const usage = await this.usage.summary({ identity });
        const ai = await this.resolveAi({ identity, wantsAi: request.wantsAi });
        return {
          status: "granted",
          grant: this.buildGrant({
            meta: existing,
            limits: this.plans.tiers[usage.plan],
            request,
            usage,
            ai,
          }),
        };
      }
    }

    // A reply-only run (explain, what did you test) is read-only: it is never counted against the
    // monthly quota and never refused for it. Its AI use is still capped by `checkAiBudget`.
    const outcome: StartRunResult =
      request.kind === "reply" ? await this.readOnlyOutcome({ identity }) : await this.usage.startRun({ identity });
    if (outcome.status === "over-quota") {
      return { status: "over-quota", quota: outcome.quota, message: outcome.message, usage: outcome.usage };
    }

    const ai = await this.resolveAi({ identity, wantsAi: request.wantsAi });
    const cloudRunId = CloudRunIdSchema.parse(`c${this.randomId()}`);
    const createdAt = this.now();
    const meta: CloudRunMeta = {
      cloudRunId,
      ownerId: identity.repositoryOwnerId,
      repository: identity.repository,
      repositoryId: identity.repositoryId,
      visibility: identity.repositoryVisibility,
      prNumber: request.prNumber,
      headSha: request.headSha,
      trigger: request.trigger,
      kind: request.kind,
      plan: outcome.usage.plan,
      status: request.kind === "test" ? "uploading" : "reply-only",
      localRunId: null,
      idempotencyKey: request.idempotencyKey,
      createdAt: createdAt.toISOString(),
      completedAt: null,
      expiresAt: new Date(createdAt.getTime() + this.plans.retentionDays * MS_PER_DAY).toISOString(),
      totalBytes: 0,
    };
    await this.storage.createRun({ meta });
    await this.storage.recordIdempotencyKey({
      repositoryId: identity.repositoryId,
      idempotencyKey: request.idempotencyKey,
      cloudRunId,
    });

    return {
      status: "granted",
      grant: this.buildGrant({ meta, limits: outcome.limits, request, usage: outcome.usage, ai }),
    };
  }

  private async readOnlyOutcome({ identity }: UsageSummaryParams): Promise<StartRunResult> {
    const usage = await this.usage.summary({ identity });
    return { status: "granted", limits: this.plans.tiers[usage.plan], usage };
  }

  async putFile(input: PutFileParams): Promise<PutFileResult> {
    const { identity, cloudRunId, area, localRunId, path, bytes, declaredSha256 } = input;
    const found = await this.findOwnedRun({ identity, cloudRunId });
    if (found.status !== "found") {
      return found;
    }
    const { meta } = found;
    if (meta.status !== "uploading") {
      return this.error({
        code: "run_not_uploading",
        message: `Run is ${meta.status} and does not accept files.`,
      });
    }
    if (!isUploadLocation({ area, localRunId })) {
      return this.error({
        code: "invalid_request",
        message: "area run needs a localRunId and area artifact forbids one.",
      });
    }
    // One run folder per cloud run: the first run-area upload fixes it, and `complete` must name
    // the same id. Artifacts live outside `runs/` and are not affected.
    if (area === "run" && localRunId !== null && meta.localRunId !== null && meta.localRunId !== localRunId) {
      return this.error({
        code: "manifest_mismatch",
        message: `Files already belong to local run ${meta.localRunId}, not ${localRunId}.`,
      });
    }

    const receipts = await this.storage.listReceipts({ cloudRunId: meta.cloudRunId });
    const fits = this.uploadFits({ receipts, bytes: bytes.byteLength, limits: this.plans.uploadLimits });
    if (fits.status === "error") {
      return fits;
    }

    let receipt: UploadReceipt;
    try {
      receipt = await this.storage.putFile({
        cloudRunId: meta.cloudRunId,
        area: UploadAreaSchema.parse(area),
        localRunId,
        path,
        bytes,
      });
    } catch (error) {
      const mapped = this.mapStorageError({ error });
      if (mapped !== null) {
        return mapped;
      }
      throw error;
    }

    if (receipt.sha256 !== declaredSha256) {
      await this.storage.deleteFile({ cloudRunId: meta.cloudRunId, area: receipt.area, localRunId, path: receipt.path });
      return this.error({
        code: "checksum_mismatch",
        message: `Uploaded bytes do not match x-sentra-sha256: ${receipt.path}`,
      });
    }
    if (area === "run" && localRunId !== null && meta.localRunId === null) {
      await this.storage.writeMeta({ meta: { ...meta, localRunId } });
    }
    return { status: "ok", receipt };
  }

  async complete({ identity, cloudRunId, manifest }: CompleteRunParams): Promise<CompleteRunResult> {
    const found = await this.findOwnedRun({ identity, cloudRunId });
    if (found.status !== "found") {
      return found;
    }
    const { meta } = found;
    if (meta.status === "reply-only") {
      return this.error({ code: "run_not_uploading", message: "A reply-only run uploads no files." });
    }

    const receipts = await this.storage.listReceipts({ cloudRunId: meta.cloudRunId });
    // The manifest must name the run folder that actually holds the uploaded files. A different id
    // can never complete: the run-area files are removed so the failed attempt leaves no orphans.
    if (meta.localRunId !== null && meta.localRunId !== manifest.localRunId) {
      if (meta.status === "ready") {
        return this.error({
          code: "run_not_uploading",
          message: "Run is already ready and the manifest differs from the upload.",
        });
      }
      await this.removeRunAreaFiles({ cloudRunId: meta.cloudRunId, localRunId: meta.localRunId });
      return this.error({
        code: "manifest_mismatch",
        message: `Manifest localRunId ${manifest.localRunId} does not match the uploaded run ${meta.localRunId}.`,
      });
    }

    const verified = verifyManifest({ manifest, receipts });
    if (meta.status === "ready") {
      if (verified.status === "error") {
        return this.error({
          code: "run_not_uploading",
          message: "Run is already ready and the manifest differs from the upload.",
        });
      }
      return { status: "ok", complete: this.completeFrom({ meta, manifest }) };
    }
    if (verified.status === "error") {
      return verified;
    }

    // Run-area receipts are deleted under the id the files were uploaded with, never under a
    // manifest id that was not used; at this point both are the same.
    const runAreaLocalRunId = meta.localRunId ?? manifest.localRunId;
    const manifestPaths = new Set(manifest.files.map((item) => receiptKey({ area: item.area, path: item.path })));
    for (const receipt of receipts) {
      if (manifestPaths.has(receiptKey({ area: receipt.area, path: receipt.path }))) {
        continue;
      }
      await this.storage.deleteFile({
        cloudRunId: meta.cloudRunId,
        area: receipt.area,
        localRunId: receipt.area === "run" ? runAreaLocalRunId : null,
        path: receipt.path,
      });
    }

    const ready: CloudRunMeta = {
      ...meta,
      status: "ready",
      completedAt: this.now().toISOString(),
      localRunId: manifest.localRunId,
      totalBytes: verified.totalBytes,
    };
    await this.storage.writeMeta({ meta: ready });
    return { status: "ok", complete: this.completeFrom({ meta: ready, manifest }) };
  }

  /** Newest ready run of this repository and PR. Expiry is the hosted layer's check, not this one. */
  async latest({ identity, prNumber }: LatestRunParams): Promise<LatestRun | null> {
    const meta = await this.storage.findLatestReady({ repositoryId: identity.repositoryId, prNumber });
    if (meta === null || meta.localRunId === null || meta.completedAt === null) {
      return null;
    }
    return {
      cloudRunId: meta.cloudRunId,
      localRunId: meta.localRunId,
      headSha: meta.headSha,
      dashboardUrl: this.dashboardUrl(meta.cloudRunId),
      completedAt: meta.completedAt,
    };
  }

  usageSummary({ identity }: UsageSummaryParams): Promise<UsageSummary> {
    return this.usage.summary({ identity });
  }

  /** Every stored file of the run area, deleted under the id it was uploaded with. */
  private async removeRunAreaFiles({ cloudRunId, localRunId }: RemoveRunAreaFilesParams): Promise<void> {
    const receipts = await this.storage.listReceipts({ cloudRunId });
    for (const receipt of receipts) {
      if (receipt.area !== "run") {
        continue;
      }
      await this.storage.deleteFile({ cloudRunId, area: "run", localRunId, path: receipt.path });
    }
  }

  private async findOwnedRun({ identity, cloudRunId }: FindOwnedRunParams): Promise<FindOwnedRunResult> {    const parsedId = CloudRunIdSchema.safeParse(cloudRunId);
    if (!parsedId.success) {
      return this.error({ code: "invalid_request", message: "cloudRunId must be c plus 24 lowercase hex characters." });
    }
    const meta = await this.storage.readMeta({ cloudRunId: parsedId.data });
    if (meta === null) {
      return this.error({ code: "run_not_found", message: "Run not found." });
    }
    // Same body as an unknown id: another repository's run is not an oracle that it exists.
    if (meta.repositoryId !== identity.repositoryId) {
      return this.error({ code: "forbidden_repository", message: "Run not found." });
    }
    return { status: "found", meta };
  }

  private async resolveAi({ identity, wantsAi }: ResolveAiParams): Promise<GrantedAi> {
    if (!wantsAi) {
      return { allowed: false, reason: "AI not requested" };
    }
    if (!this.aiConfigured) {
      return { allowed: false, reason: "AI is not configured on this server" };
    }
    const budget = await this.usage.checkAiBudget({ identity });
    if (budget.status === "over-quota") {
      return { allowed: false, reason: budget.message };
    }
    return { allowed: true, reason: null };
  }

  private buildGrant({ meta, limits, request, usage, ai }: BuildGrantParams): RunGrant {
    return {
      status: "granted",
      cloudRunId: meta.cloudRunId,
      grantedProfiles: request.requestedProfiles.slice(0, limits.maxProfiles),
      droppedProfiles: request.requestedProfiles.slice(limits.maxProfiles),
      grantedSlots: Math.min(request.requestedSlots, limits.maxBrowserSlots),
      ai,
      usage,
      expiresAt: meta.expiresAt,
      dashboardUrl: this.dashboardUrl(meta.cloudRunId),
      uploadLimits: this.plans.uploadLimits,
    };
  }

  private completeFrom({ meta, manifest }: CompleteFromParams): UploadComplete {
    return {
      cloudRunId: meta.cloudRunId,
      dashboardUrl: this.dashboardUrl(meta.cloudRunId),
      reportUrl:
        manifest.reportPath === null ? null : this.artifactUrl({ cloudRunId: meta.cloudRunId, path: manifest.reportPath }),
      replayUrl:
        manifest.replayPath === null ? null : this.artifactUrl({ cloudRunId: meta.cloudRunId, path: manifest.replayPath }),
      expiresAt: meta.expiresAt,
    };
  }

  private uploadFits({ receipts, bytes, limits }: UploadFitsParams): UploadFitsResult {
    if (bytes > limits.maxFileBytes) {
      return this.error({
        code: "file_too_large",
        message: `File is ${bytes} bytes; the limit is ${limits.maxFileBytes}.`,
      });
    }
    const totalBytes = totalOf({ receipts });
    if (totalBytes + bytes > limits.maxTotalBytes) {
      return this.error({
        code: "upload_too_large",
        message: `Upload would hold ${totalBytes + bytes} bytes; the limit is ${limits.maxTotalBytes}.`,
      });
    }
    if (receipts.length + 1 > limits.maxFiles) {
      return this.error({
        code: "upload_too_large",
        message: `Upload would hold ${receipts.length + 1} files; the limit is ${limits.maxFiles}.`,
      });
    }
    return { status: "fits" };
  }

  private mapStorageError({ error }: StorageErrorParams): CloudRunError | null {
    // Storage reports a refused path with the stable `unsafe_path` code; it decodes nothing and
    // refuses a raw `%`, so the HTTP layer must have passed the once-decoded path.
    if (hasErrorCode({ error, code: "unsafe_path" })) {
      return this.error({ code: "unsafe_path", message: "File path is not accepted." });
    }
    // A valid path whose parent is an existing file (EEXIST/ENOTDIR/EISDIR) is a client mistake,
    // never a 500.
    if (isErrno({ error, codes: ["EEXIST", "ENOTDIR", "EISDIR"] })) {
      return this.error({ code: "path_conflict", message: "File path conflicts with an existing file." });
    }
    return null;
  }

  private dashboardUrl(cloudRunId: CloudRunId): string {
    return `${this.publicUrl}/r/${cloudRunId}`;
  }

  private artifactUrl({ cloudRunId, path }: ArtifactUrlParams): string {
    return `${this.publicUrl}/a/${cloudRunId}/${path}`;
  }

  private error({ code, message }: ErrorParams): CloudRunError {
    return { status: "error", code, message };
  }
}

function verifyManifest({ manifest, receipts }: VerifyManifestParams): VerifyManifestResult {
  const stored = new Map(receipts.map((receipt) => [receiptKey(receipt), receipt]));
  let totalBytes = 0;

  // `run.json` is what the hosted dashboard reads: it must be listed in the manifest, not merely
  // present as a receipt, or the cleanup below would delete it after the run became ready.
  const runJsonEntry = manifest.files.some((entry) => entry.area === "run" && entry.path === RUN_JSON_PATH);
  if (!runJsonEntry) {
    return {
      status: "error",
      code: "run_json_missing",
      message: "The manifest does not list runs/<localRunId>/run.json.",
    };
  }

  for (const entry of manifest.files) {
    const found = stored.get(receiptKey({ area: entry.area, path: entry.path }));
    if (found === undefined || found.bytes !== entry.bytes || found.sha256 !== entry.sha256) {
      return {
        status: "error",
        code: "manifest_mismatch",
        message: `Manifest entry has no matching upload: ${entry.path}`,
      };
    }
    totalBytes += entry.bytes;
  }

  // A report or replay path links to an artifact, so it has to be one of the manifest's artifact
  // entries: a receipt alone is not enough because the cleanup would delete it after completion.
  const artifacts = [manifest.reportPath, manifest.replayPath];
  for (const artifactPath of artifacts) {
    if (artifactPath === null) {
      continue;
    }
    const listed = manifest.files.some((entry) => entry.area === "artifact" && entry.path === artifactPath);
    if (!listed) {
      return {
        status: "error",
        code: "manifest_mismatch",
        message: `Manifest artifact is not listed in files: ${artifactPath}`,
      };
    }
  }

  return { status: "ok", totalBytes };
}

function isUploadLocation({ area, localRunId }: UploadLocationCheckParams): boolean {
  if (UploadAreaSchema.safeParse(area).success === false) {
    return false;
  }
  if (localRunId === null) {
    return area === "artifact";
  }
  return area === "run" && LocalRunIdSchema.safeParse(localRunId).success;
}

function receiptKey({ area, path }: ReceiptKeyParams): string {
  return `${area}\n${path}`;
}

function totalOf({ receipts }: TotalOfParams): number {
  let total = 0;
  for (const receipt of receipts) {
    total += receipt.bytes;
  }
  return total;
}

function isErrno({ error, codes }: ErrnoParams): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    codes.includes(error.code)
  );
}

function hasErrorCode({ error, code }: ErrorCodeParams): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
