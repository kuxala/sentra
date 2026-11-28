import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  CloudFilePathSchema,
  CloudRunIdSchema,
  CloudRunMetaSchema,
  LocalRunIdSchema,
  UploadAreaSchema,
  UploadReceiptSchema,
} from "@sentra/contracts";
import type { CloudFilePath, CloudRunId, CloudRunMeta, UploadArea, UploadReceipt } from "@sentra/contracts";
import type {
  CreateRunParams,
  DeleteRunParams,
  FileLocationParams,
  FindByIdempotencyKeyParams,
  FindLatestReadyParams,
  ListExpiredParams,
  ListReceiptsParams,
  LocalRunsRootParams,
  PutFileParams,
  ReadMetaParams,
  RecordIdempotencyKeyParams,
  ResolveArtifactParams,
  RunStorage,
  WriteMetaParams,
} from "./run-storage";

const CLOUD_RUNS_FOLDER = "cloud-runs";
const IDEMPOTENCY_FOLDER = "idempotency";
const RUNS_FOLDER = "runs";
const ARTIFACTS_FOLDER = "artifacts";
const META_FILE = "meta.json";
const RECEIPTS_FILE = "receipts.json";

export interface DiskRunStorageOptions {
  dataDir: string;
}

interface JsonSchema<Value> {
  safeParse(input: unknown): { success: true; data: Value } | { success: false };
}

interface CloudRunIdParams {
  cloudRunId: CloudRunId;
}

interface WriteReceiptsParams {
  cloudRunId: CloudRunId;
  receipts: UploadReceipt[];
}

interface ReadJsonParams<Value> {
  target: string;
  schema: JsonSchema<Value>;
}

interface WriteJsonParams {
  target: string;
  value: unknown;
}

interface PathParams {
  path: string;
}

interface TargetParams {
  target: string;
}

interface ContainmentParams {
  base: string;
  target: string;
}

interface ReceiptKeyParams {
  area: UploadArea;
  path: CloudFilePath;
}

interface ParseFilePathParams {
  path: CloudFilePath;
}

interface ErrnoParams {
  error: unknown;
  code: string;
}

interface ResolvedFile {
  base: string;
  target: string;
  path: CloudFilePath;
}

type AreaLocationParams = Pick<FileLocationParams, "cloudRunId" | "area" | "localRunId">;

interface AtomicWriteParams {
  target: string;
  data: string | Uint8Array;
}

/** Thrown when a path would leave its storage root. `code` is stable for callers and tests. */
export class UnsafePathError extends Error {
  readonly code = "unsafe_path";

  constructor(message: string) {
    super(message);
    this.name = "UnsafePathError";
  }
}

/**
 * Runs on the local filesystem under `<dataDir>`:
 * `cloud-runs/<cloudRunId>/{meta.json,receipts.json,runs/<localRunId>/…,artifacts/…}` and
 * `idempotency/<sha256>.json`. Object storage can replace it behind `RunStorage` later.
 */
export class DiskRunStorage implements RunStorage {
  private readonly cloudRunsRoot: string;
  private readonly idempotencyRoot: string;

  constructor({ dataDir }: DiskRunStorageOptions) {
    const root = resolve(dataDir);
    this.cloudRunsRoot = join(root, CLOUD_RUNS_FOLDER);
    this.idempotencyRoot = join(root, IDEMPOTENCY_FOLDER);
  }

  async createRun({ meta }: CreateRunParams): Promise<void> {
    const parsed = CloudRunMetaSchema.parse(meta);
    await mkdir(this.cloudRunsRoot, { recursive: true });
    const folder = await this.safeRunFolder({ cloudRunId: parsed.cloudRunId });
    // No `recursive` here: an existing folder means the window for creating this run is gone.
    await mkdir(folder);
    await this.writeJson({ target: join(folder, META_FILE), value: parsed });
  }

  async readMeta({ cloudRunId }: ReadMetaParams): Promise<CloudRunMeta | null> {
    const folder = await this.safeRunFolder({ cloudRunId });
    return this.readJson({ target: join(folder, META_FILE), schema: CloudRunMetaSchema });
  }

  async writeMeta({ meta }: WriteMetaParams): Promise<void> {
    const parsed = CloudRunMetaSchema.parse(meta);
    const folder = await this.safeRunFolder({ cloudRunId: parsed.cloudRunId });
    await this.writeJson({ target: join(folder, META_FILE), value: parsed });
  }

  async putFile({ cloudRunId, area, localRunId, path, bytes }: PutFileParams): Promise<UploadReceipt> {
    const location = await this.resolveFile({ cloudRunId, area, localRunId, path });
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await this.atomicWrite({ target: location.target, data: bytes });
    const receipt = UploadReceiptSchema.parse({
      area: UploadAreaSchema.parse(area),
      path: location.path,
      bytes: bytes.byteLength,
      sha256,
    });
    const receipts = await this.readReceipts({ cloudRunId });
    const next = receipts.filter((item) => receiptKey(item) !== receiptKey(receipt));
    next.push(receipt);
    await this.writeReceipts({ cloudRunId, receipts: next });
    return receipt;
  }

  async listReceipts({ cloudRunId }: ListReceiptsParams): Promise<UploadReceipt[]> {
    return this.readReceipts({ cloudRunId });
  }

  async deleteFile({ cloudRunId, area, localRunId, path }: FileLocationParams): Promise<void> {
    const location = await this.resolveFile({ cloudRunId, area, localRunId, path });
    await this.unlinkIfPresent({ target: location.target });
    const receipts = await this.readReceipts({ cloudRunId });
    const key = receiptKey({ area: UploadAreaSchema.parse(area), path: location.path });
    const next = receipts.filter((item) => receiptKey(item) !== key);
    if (next.length !== receipts.length) {
      await this.writeReceipts({ cloudRunId, receipts: next });
    }
  }

  /**
   * Realpath of the stored file, or null when it does not exist. A path that escapes the
   * artifact root, including through a symlink, is refused with `unsafe_path`.
   */
  async resolveArtifact({ cloudRunId, path }: ResolveArtifactParams): Promise<string | null> {
    const base = this.areaBase({ cloudRunId, area: "artifact", localRunId: null });
    const parsed = parseFilePath({ path });
    const rootReal = await realpathOrNull({ path: this.cloudRunsRoot });
    const baseReal = await realpathOrNull({ path: base });
    if (rootReal === null || baseReal === null) {
      return null;
    }
    if (!isInside({ base: rootReal, target: baseReal })) {
      throw new UnsafePathError(`artifact root escapes the storage root: ${path}`);
    }
    const fileReal = await realpathOrNull({ path: resolve(baseReal, parsed) });
    if (fileReal === null) {
      return null;
    }
    if (!isInside({ base: baseReal, target: fileReal })) {
      throw new UnsafePathError(`artifact path escapes its root: ${path}`);
    }
    return (await stat(fileReal)).isFile() ? fileReal : null;
  }

  async localRunsRoot({ cloudRunId }: LocalRunsRootParams): Promise<string> {
    const folder = await this.safeRunFolder({ cloudRunId });
    const runsRoot = join(folder, RUNS_FOLDER);
    await this.assertContained({ base: folder, target: runsRoot });
    await this.assertContained({ base: this.cloudRunsRoot, target: runsRoot });
    return runsRoot;
  }

  async findByIdempotencyKey({ repositoryId, idempotencyKey }: FindByIdempotencyKeyParams): Promise<CloudRunId | null> {
    return this.readJson({
      target: this.idempotencyFile({ repositoryId, idempotencyKey }),
      schema: CloudRunIdSchema,
    });
  }

  async recordIdempotencyKey({ repositoryId, idempotencyKey, cloudRunId }: RecordIdempotencyKeyParams): Promise<void> {
    const id = CloudRunIdSchema.parse(cloudRunId);
    await this.atomicWrite({
      target: this.idempotencyFile({ repositoryId, idempotencyKey }),
      data: JSON.stringify(id),
    });
  }

  async findLatestReady({ repositoryId, prNumber }: FindLatestReadyParams): Promise<CloudRunMeta | null> {
    let latest: CloudRunMeta | null = null;
    let latestCompletedMs = Number.NEGATIVE_INFINITY;
    // One readdir and one meta.json read per run. Fine while a tenant has hundreds of runs;
    // a shared index replaces this if that stops being true.
    for (const cloudRunId of await this.listRunFolderIds()) {
      const meta = await this.readMetaForScan({ cloudRunId });
      if (meta === null || meta.status !== "ready" || meta.completedAt === null) {
        continue;
      }
      if (meta.repositoryId !== repositoryId || meta.prNumber !== prNumber) {
        continue;
      }
      const completedMs = Date.parse(meta.completedAt);
      if (Number.isNaN(completedMs)) {
        continue;
      }
      if (completedMs > latestCompletedMs) {
        latest = meta;
        latestCompletedMs = completedMs;
      }
    }
    return latest;
  }

  async deleteRun({ cloudRunId }: DeleteRunParams): Promise<void> {
    const folder = await this.safeRunFolder({ cloudRunId });
    await rm(folder, { recursive: true, force: true });
    await this.removeIdempotencyEntries({ cloudRunId });
  }

  async listExpired({ now }: ListExpiredParams): Promise<CloudRunId[]> {
    const expired: CloudRunId[] = [];
    const nowMs = now.getTime();
    for (const cloudRunId of await this.listRunFolderIds()) {
      const meta = await this.readMetaForScan({ cloudRunId });
      if (meta === null) {
        continue;
      }
      const expiresMs = Date.parse(meta.expiresAt);
      if (!Number.isNaN(expiresMs) && expiresMs <= nowMs) {
        expired.push(cloudRunId);
      }
    }
    return expired.sort();
  }

  /** Schema-validated run folder; callers never build a path from a raw id. */
  private runFolder({ cloudRunId }: CloudRunIdParams): string {
    return join(this.cloudRunsRoot, CloudRunIdSchema.parse(cloudRunId));
  }

  private async safeRunFolder({ cloudRunId }: CloudRunIdParams): Promise<string> {
    const folder = this.runFolder({ cloudRunId });
    await this.assertContained({ base: this.cloudRunsRoot, target: folder });
    return folder;
  }

  /** Root of one upload area: `runs/<localRunId>` or `artifacts`. */
  private areaBase({ cloudRunId, area, localRunId }: AreaLocationParams): string {
    const parsedArea = UploadAreaSchema.parse(area);
    const folder = this.runFolder({ cloudRunId });
    if (parsedArea === "artifact") {
      if (localRunId !== null) {
        throw new Error("localRunId must be null for the artifact area");
      }
      return join(folder, ARTIFACTS_FOLDER);
    }
    if (localRunId === null) {
      throw new Error("localRunId is required for the run area");
    }
    return join(folder, RUNS_FOLDER, LocalRunIdSchema.parse(localRunId));
  }

  private async resolveFile(params: FileLocationParams): Promise<ResolvedFile> {
    const base = this.areaBase(params);
    const path = parseFilePath({ path: params.path });
    const target = resolve(base, path);
    // Inside the area, and inside the storage root: the second check catches a symlinked
    // run or local-run folder, where the area's own real path is already outside the root.
    await this.assertContained({ base, target });
    await this.assertContained({ base: this.cloudRunsRoot, target });
    return { base, target, path };
  }

  /**
   * Lexical check, then realpath of the deepest existing ancestor of both paths. That catches a
   * symlinked parent without requiring the file itself to exist yet (uploads create it).
   *
   * This is check-then-act: a local process could swap a parent for a symlink between the check
   * and the write. Only this process writes under `dataDir`, and a local symlink race is outside
   * the remote threat model; the uploader cannot create symlinks through this API.
   */
  private async assertContained({ base, target }: ContainmentParams): Promise<void> {
    if (!isInside({ base, target })) {
      throw new UnsafePathError(`path escapes its storage root: ${target}`);
    }
    const baseReal = await realpathOfExistingAncestor({ path: base });
    const targetReal = await realpathOfExistingAncestor({ path: target });
    if (baseReal === null || targetReal === null || !isInside({ base: baseReal, target: targetReal })) {
      throw new UnsafePathError(`path escapes its storage root: ${target}`);
    }
  }

  private async readReceipts({ cloudRunId }: CloudRunIdParams): Promise<UploadReceipt[]> {
    const folder = await this.safeRunFolder({ cloudRunId });
    const raw = await this.readJsonUnknown({ target: join(folder, RECEIPTS_FILE) });
    if (!Array.isArray(raw)) {
      return [];
    }
    const receipts: UploadReceipt[] = [];
    for (const item of raw) {
      const parsed = UploadReceiptSchema.safeParse(item);
      if (parsed.success) {
        receipts.push(parsed.data);
      }
    }
    return receipts;
  }

  private async writeReceipts({ cloudRunId, receipts }: WriteReceiptsParams): Promise<void> {
    const folder = await this.safeRunFolder({ cloudRunId });
    await this.writeJson({ target: join(folder, RECEIPTS_FILE), value: receipts });
  }

  private async readMetaForScan({ cloudRunId }: CloudRunIdParams): Promise<CloudRunMeta | null> {
    try {
      return await this.readMeta({ cloudRunId });
    } catch {
      // An unreadable or unsafe run folder is skipped, not fatal to the scan.
      return null;
    }
  }

  private async listRunFolderIds(): Promise<CloudRunId[]> {
    let entries;
    try {
      entries = await readdir(this.cloudRunsRoot, { withFileTypes: true });
    } catch {
      return [];
    }
    const ids: CloudRunId[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const parsed = CloudRunIdSchema.safeParse(entry.name);
      if (parsed.success) {
        ids.push(parsed.data);
      }
    }
    return ids;
  }

  private idempotencyFile({ repositoryId, idempotencyKey }: FindByIdempotencyKeyParams): string {
    const hash = createHash("sha256").update(`${repositoryId}:${idempotencyKey}`).digest("hex");
    return join(this.idempotencyRoot, `${hash}.json`);
  }

  private async removeIdempotencyEntries({ cloudRunId }: CloudRunIdParams): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.idempotencyRoot);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) {
        continue;
      }
      const target = join(this.idempotencyRoot, name);
      const stored = await this.readJson({ target, schema: CloudRunIdSchema });
      if (stored === cloudRunId) {
        await this.unlinkIfPresent({ target });
      }
    }
  }

  private async readJson<Value>({ target, schema }: ReadJsonParams<Value>): Promise<Value | null> {
    const raw = await this.readJsonUnknown({ target });
    if (raw === null) {
      return null;
    }
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  private async readJsonUnknown({ target }: TargetParams): Promise<unknown | null> {
    try {
      return JSON.parse(await readFile(target, "utf8")) as unknown;
    } catch {
      return null;
    }
  }

  private async writeJson({ target, value }: WriteJsonParams): Promise<void> {
    await this.atomicWrite({ target, data: `${JSON.stringify(value, null, 2)}\n` });
  }

  /**
   * Temp file in the same directory, then rename: readers never see a half-written file.
   * The parent was containment-checked just before this write (check-then-act, see
   * `assertContained`); only this process writes under `dataDir`.
   */
  private async atomicWrite({ target, data }: AtomicWriteParams): Promise<void> {
    const folder = dirname(target);
    await mkdir(folder, { recursive: true });
    const temp = join(folder, `.tmp-${randomUUID()}`);
    try {
      await writeFile(temp, data);
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  private async unlinkIfPresent({ target }: TargetParams): Promise<void> {
    try {
      await unlink(target);
    } catch (error) {
      if (!isErrno({ error, code: "ENOENT" })) {
        throw error;
      }
    }
  }
}

/**
 * The single canonical path for a file: the schema-validated string is used unchanged for the
 * filesystem lookup and the receipt. Percent-encoding is refused instead of decoded, so the
 * receipt, the manifest and the file on disk can never name two different files. The HTTP layer
 * decodes query values once, before it calls storage.
 */
function parseFilePath({ path }: ParseFilePathParams): CloudFilePath {
  const parsed = CloudFilePathSchema.safeParse(path);
  if (!parsed.success) {
    throw new UnsafePathError(`unsafe path: ${path}`);
  }
  if (parsed.data.includes("%")) {
    throw new UnsafePathError(`percent-encoded path is not accepted: ${path}`);
  }
  return parsed.data;
}

/** Receipts are unique per area and path; a re-upload replaces the previous line. */
function receiptKey({ area, path }: ReceiptKeyParams): string {
  return `${area}\n${path}`;
}

function isInside({ base, target }: ContainmentParams): boolean {
  const path = relative(base, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function realpathOrNull({ path }: PathParams): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

async function realpathOfExistingAncestor({ path }: PathParams): Promise<string | null> {
  let current = path;
  for (;;) {
    const resolved = await realpathOrNull({ path: current });
    if (resolved !== null) {
      return resolved;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function isErrno({ error, code }: ErrnoParams): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
