import type { CloudFilePath, CloudRunId, CloudRunMeta, LocalRunId, UploadArea, UploadReceipt } from "@sentra/contracts";

/**
 * Where uploaded runs live. Disk today, object storage later: nothing above this interface reads
 * the data directory or builds a path. Every method takes one object and returns a promise.
 */

export interface CreateRunParams {
  meta: CloudRunMeta;
}

export interface ReadMetaParams {
  cloudRunId: CloudRunId;
}

export interface WriteMetaParams {
  meta: CloudRunMeta;
}

/** One file inside a cloud run. `localRunId` selects the run folder, or is null for an artifact. */
export interface FileLocationParams {
  cloudRunId: CloudRunId;
  area: UploadArea;
  /** Required when `area` is `run`, null when it is `artifact`. */
  localRunId: LocalRunId | null;
  /** Relative to the area root. */
  path: CloudFilePath;
}

export interface PutFileParams extends FileLocationParams {
  bytes: Uint8Array;
}

export interface ListReceiptsParams {
  cloudRunId: CloudRunId;
}

export interface ResolveArtifactParams {
  cloudRunId: CloudRunId;
  path: CloudFilePath;
}

export interface LocalRunsRootParams {
  cloudRunId: CloudRunId;
}

export interface FindByIdempotencyKeyParams {
  repositoryId: string;
  idempotencyKey: string;
}

export interface RecordIdempotencyKeyParams extends FindByIdempotencyKeyParams {
  cloudRunId: CloudRunId;
}

export interface FindLatestReadyParams {
  repositoryId: string;
  prNumber: number | null;
}

export interface DeleteRunParams {
  cloudRunId: CloudRunId;
}

export interface ListExpiredParams {
  now: Date;
}

export interface RunStorage {
  /** Writes `meta.json` and fails when the run folder already exists. */
  createRun(params: CreateRunParams): Promise<void>;
  readMeta(params: ReadMetaParams): Promise<CloudRunMeta | null>;
  /** Atomic: readers see the old file or the new one, never a partial write. */
  writeMeta(params: WriteMetaParams): Promise<void>;
  /** Stores the bytes, computes their SHA-256 and records the receipt. */
  putFile(params: PutFileParams): Promise<UploadReceipt>;
  listReceipts(params: ListReceiptsParams): Promise<UploadReceipt[]>;
  deleteFile(params: FileLocationParams): Promise<void>;
  /** Absolute path of a stored artifact, or null when it does not exist. */
  resolveArtifact(params: ResolveArtifactParams): Promise<string | null>;
  /** Absolute path of the cloud run's `runs/` folder, for the hosted read model. */
  localRunsRoot(params: LocalRunsRootParams): Promise<string>;
  findByIdempotencyKey(params: FindByIdempotencyKeyParams): Promise<CloudRunId | null>;
  recordIdempotencyKey(params: RecordIdempotencyKeyParams): Promise<void>;
  /** Newest `ready` run of that repository and PR by `completedAt`. */
  findLatestReady(params: FindLatestReadyParams): Promise<CloudRunMeta | null>;
  /** Removes the whole run folder and every idempotency entry pointing at it. */
  deleteRun(params: DeleteRunParams): Promise<void>;
  /** Cloud run ids whose `expiresAt` is at or before `now`. */
  listExpired(params: ListExpiredParams): Promise<CloudRunId[]>;
}
