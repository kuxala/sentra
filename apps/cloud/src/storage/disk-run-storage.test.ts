/// <reference types="node" />
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";
import type { CloudRunId, CloudRunMeta } from "@sentra/contracts";
import { DiskRunStorage, UnsafePathError } from "./disk-run-storage";
import type { DiskRunStorageOptions } from "./disk-run-storage";
import { startRetentionSweeper } from "./retention-sweeper";
import type { DeleteRunParams } from "./run-storage";

const NOW = new Date("2026-01-07T00:00:00.000Z");
const EXPIRES_LATER = "2026-01-08T00:00:00.000Z";
const EXPIRES_EARLIER = "2026-01-06T00:00:00.000Z";

interface StorageFixture {
  dataDir: string;
  storage: DiskRunStorage;
}

interface CreateMetaParams {
  cloudRunId: CloudRunId;
  overrides?: Partial<CloudRunMeta>;
}

interface ErrnoParams {
  error: unknown;
  code: string;
}

interface PathExistsParams {
  path: string;
}

interface WaitForParams {
  check: () => Promise<boolean>;
  timeoutMs?: number;
}

interface SleepParams {
  ms: number;
}

async function createFixture(t: TestContext): Promise<StorageFixture> {
  const dataDir = await mkdtemp(join(tmpdir(), "sentra-cloud-storage-"));
  t.after(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });
  return { dataDir, storage: new DiskRunStorage({ dataDir }) };
}

function newCloudRunId(): CloudRunId {
  return `c${randomBytes(12).toString("hex")}`;
}

function createMeta({ cloudRunId, overrides }: CreateMetaParams): CloudRunMeta {
  return {
    cloudRunId,
    ownerId: "1001",
    repository: "acme/web",
    repositoryId: "1002",
    visibility: "public",
    prNumber: 7,
    headSha: "0123456789abcdef0123456789abcdef01234567",
    trigger: "push",
    kind: "test",
    plan: "free",
    status: "uploading",
    localRunId: "run-local-1",
    idempotencyKey: `key-${randomUUID()}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    expiresAt: EXPIRES_LATER,
    totalBytes: 0,
    ...overrides,
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function isErrno({ error, code }: ErrnoParams): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function isUnsafePath(error: unknown): boolean {
  return error instanceof UnsafePathError && error.code === "unsafe_path";
}

function isZodError(error: unknown): boolean {
  return error instanceof Error && error.name === "ZodError";
}

async function pathExists({ path }: PathExistsParams): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function waitFor({ check, timeoutMs = 2000 }: WaitForParams): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  throw new Error("condition was not met in time");
}

async function sleep({ ms }: SleepParams): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

interface FailingStorageOptions extends DiskRunStorageOptions {
  failingCloudRunId: CloudRunId;
}

class FailingDeleteStorage extends DiskRunStorage {
  private readonly failingCloudRunId: CloudRunId;

  constructor({ dataDir, failingCloudRunId }: FailingStorageOptions) {
    super({ dataDir });
    this.failingCloudRunId = failingCloudRunId;
  }

  override async deleteRun({ cloudRunId }: DeleteRunParams): Promise<void> {
    if (cloudRunId === this.failingCloudRunId) {
      throw new Error("simulated delete failure");
    }
    return super.deleteRun({ cloudRunId });
  }
}

describe("DiskRunStorage", () => {
  it("creates a run, reads its meta and rewrites it atomically", async (t) => {
    const { dataDir, storage } = await createFixture(t);
    const cloudRunId = newCloudRunId();
    const meta = createMeta({ cloudRunId });

    await storage.createRun({ meta });
    assert.deepEqual(await storage.readMeta({ cloudRunId }), meta);
    assert.deepEqual(await storage.readMeta({ cloudRunId: newCloudRunId() }), null);

    const stored: unknown = JSON.parse(await readFile(join(dataDir, "cloud-runs", cloudRunId, "meta.json"), "utf8"));
    assert.equal((stored as CloudRunMeta).cloudRunId, cloudRunId);

    await assert.rejects(storage.createRun({ meta }), (error: unknown) => isErrno({ error, code: "EEXIST" }));

    const completed: CloudRunMeta = {
      ...meta,
      status: "ready",
      completedAt: "2026-01-02T00:00:00.000Z",
      totalBytes: 42,
    };
    await storage.writeMeta({ meta: completed });
    assert.deepEqual(await storage.readMeta({ cloudRunId }), completed);

    await writeFile(join(dataDir, "cloud-runs", cloudRunId, "meta.json"), "{not json");
    assert.equal(await storage.readMeta({ cloudRunId }), null);
  });

  it("stores bytes and returns the server-computed hash and size", async (t) => {
    const { dataDir, storage } = await createFixture(t);
    const cloudRunId = newCloudRunId();
    await storage.createRun({ meta: createMeta({ cloudRunId }) });
    const bytes = encode("hello sentra\n");

    const receipt = await storage.putFile({ cloudRunId, area: "run", localRunId: "run-local-1", path: "screenshots/home.png", bytes });

    assert.deepEqual(receipt, {
      area: "run",
      path: "screenshots/home.png",
      bytes: 13,
      sha256: sha256(bytes),
    });
    const stored = await readFile(join(dataDir, "cloud-runs", cloudRunId, "runs", "run-local-1", "screenshots", "home.png"), "utf8");
    assert.equal(stored, "hello sentra\n");
    assert.deepEqual(await storage.listReceipts({ cloudRunId }), [receipt]);
  });

  it("replaces the receipt for the same area and path and keeps the other area", async (t) => {
    const { storage } = await createFixture(t);
    const cloudRunId = newCloudRunId();
    await storage.createRun({ meta: createMeta({ cloudRunId }) });
    const first = encode("first body");
    const second = encode("second body, longer");

    await storage.putFile({ cloudRunId, area: "run", localRunId: "run-local-1", path: "run.json", bytes: first });
    const replaced = await storage.putFile({ cloudRunId, area: "run", localRunId: "run-local-1", path: "run.json", bytes: second });

    assert.deepEqual(await storage.listReceipts({ cloudRunId }), [
      { area: "run", path: "run.json", bytes: second.byteLength, sha256: sha256(second) },
    ]);

    await storage.putFile({ cloudRunId, area: "artifact", localRunId: null, path: "run.json", bytes: first });
    assert.deepEqual(await storage.listReceipts({ cloudRunId }), [
      replaced,
      { area: "artifact", path: "run.json", bytes: first.byteLength, sha256: sha256(first) },
    ]);
  });

  it("keeps receipt paths canonical and one-to-one with the stored file", async (t) => {
    const { dataDir, storage } = await createFixture(t);
    const cloudRunId = newCloudRunId();
    await storage.createRun({ meta: createMeta({ cloudRunId }) });
    const artifacts = join(dataDir, "cloud-runs", cloudRunId, "artifacts");

    await assert.rejects(
      storage.putFile({ cloudRunId, area: "artifact", localRunId: null, path: "x%2Fy.txt", bytes: encode("encoded") }),
      (error: unknown) => isUnsafePath(error),
    );

    const receipt = await storage.putFile({ cloudRunId, area: "artifact", localRunId: null, path: "x/y.txt", bytes: encode("plain") });
    assert.equal(receipt.path, "x/y.txt");
    assert.equal(await readFile(join(artifacts, receipt.path), "utf8"), "plain");
    assert.deepEqual(await storage.listReceipts({ cloudRunId }), [receipt]);
    assert.equal(await pathExists({ path: join(artifacts, "x%2Fy.txt") }), false);

    const resolved = await storage.resolveArtifact({ cloudRunId, path: "x/y.txt" });
    assert.ok(resolved !== null);
    assert.equal(await readFile(resolved, "utf8"), "plain");

    await assert.rejects(
      storage.putFile({ cloudRunId, area: "artifact", localRunId: null, path: "%252e%252e/escape.txt", bytes: encode("x") }),
      (error: unknown) => isUnsafePath(error),
    );
    await assert.rejects(
      storage.resolveArtifact({ cloudRunId, path: "%252e%252e/escape.txt" }),
      (error: unknown) => isUnsafePath(error),
    );
  });

  it("rejects traversal paths before writing anything", async (t) => {
    const { dataDir, storage } = await createFixture(t);
    const cloudRunId = newCloudRunId();
    const attempts = ["../escape.txt", "a/../../escape.txt", "/tmp/escape.txt", "a\\b.txt", "%2e%2e/escape.txt", "a/%2E%2E/escape.txt", "..%2fescape.txt"];

    for (const path of attempts) {
      await assert.rejects(
        storage.putFile({ cloudRunId, area: "run", localRunId: "run-local-1", path, bytes: encode("x") }),
        (error: unknown) => isUnsafePath(error),
      );
    }
    await assert.rejects(
      storage.putFile({ cloudRunId, area: "artifact", localRunId: null, path: "../escape.html", bytes: encode("x") }),
      (error: unknown) => isUnsafePath(error),
    );

    assert.equal(await pathExists({ path: join(dataDir, "cloud-runs", cloudRunId) }), false);
    assert.equal(await pathExists({ path: join(dataDir, "escape.txt") }), false);
  });

  it("requires localRunId for the run area and forbids it for artifacts", async (t) => {
    const { storage } = await createFixture(t);
    const cloudRunId = newCloudRunId();

    await assert.rejects(
      storage.putFile({ cloudRunId, area: "run", localRunId: null, path: "run.json", bytes: encode("x") }),
      /localRunId is required for the run area/,
    );
    await assert.rejects(
      storage.putFile({ cloudRunId, area: "artifact", localRunId: "run-local-1", path: "report.html", bytes: encode("x") }),
      /localRunId must be null for the artifact area/,
    );
    await assert.rejects(
      storage.putFile({ cloudRunId, area: "run", localRunId: "../escape", path: "run.json", bytes: encode("x") }),
      (error: unknown) => isZodError(error),
    );
  });

  it("round-trips idempotency keys per repository", async (t) => {
    const { dataDir, storage } = await createFixture(t);
    const idempotencyKey = `attempt-${randomUUID()}`;

    assert.equal(await storage.findByIdempotencyKey({ repositoryId: "1002", idempotencyKey }), null);

    const first = newCloudRunId();
    await storage.recordIdempotencyKey({ repositoryId: "1002", idempotencyKey, cloudRunId: first });
    assert.equal(await storage.findByIdempotencyKey({ repositoryId: "1002", idempotencyKey }), first);
    assert.equal(await storage.findByIdempotencyKey({ repositoryId: "9999", idempotencyKey }), null);
    assert.equal(await pathExists({ path: join(dataDir, "idempotency") }), true);

    const second = newCloudRunId();
    await storage.recordIdempotencyKey({ repositoryId: "1002", idempotencyKey, cloudRunId: second });
    assert.equal(await storage.findByIdempotencyKey({ repositoryId: "1002", idempotencyKey }), second);
  });

  it("finds the newest ready run of one repository and PR", async (t) => {
    const { storage } = await createFixture(t);
    const older = newCloudRunId();
    const newest = newCloudRunId();
    const uploading = newCloudRunId();
    const otherPr = newCloudRunId();
    const otherRepo = newCloudRunId();

    await storage.createRun({
      meta: createMeta({
        cloudRunId: older,
        overrides: { repositoryId: "1002", prNumber: 7, status: "ready", completedAt: "2026-01-01T10:00:00.000Z" },
      }),
    });
    await storage.createRun({
      meta: createMeta({
        cloudRunId: newest,
        overrides: { repositoryId: "1002", prNumber: 7, status: "ready", completedAt: "2026-01-01T12:00:00.000Z" },
      }),
    });
    await storage.createRun({
      meta: createMeta({
        cloudRunId: uploading,
        overrides: { repositoryId: "1002", prNumber: 7, status: "uploading", completedAt: null },
      }),
    });
    await storage.createRun({
      meta: createMeta({
        cloudRunId: otherPr,
        overrides: { repositoryId: "1002", prNumber: 8, status: "ready", completedAt: "2026-01-01T13:00:00.000Z" },
      }),
    });
    await storage.createRun({
      meta: createMeta({
        cloudRunId: otherRepo,
        overrides: { repositoryId: "9999", prNumber: 7, status: "ready", completedAt: "2026-01-01T14:00:00.000Z" },
      }),
    });

    assert.equal((await storage.findLatestReady({ repositoryId: "1002", prNumber: 7 }))?.cloudRunId, newest);
    assert.equal((await storage.findLatestReady({ repositoryId: "1002", prNumber: 8 }))?.cloudRunId, otherPr);
    assert.equal((await storage.findLatestReady({ repositoryId: "9999", prNumber: 7 }))?.cloudRunId, otherRepo);
    assert.equal(await storage.findLatestReady({ repositoryId: "1002", prNumber: 9 }), null);
  });

  it("lists runs whose expiry is at or before now", async (t) => {
    const { storage } = await createFixture(t);
    const at = newCloudRunId();
    const before = newCloudRunId();
    const after = newCloudRunId();

    await storage.createRun({ meta: createMeta({ cloudRunId: at, overrides: { expiresAt: NOW.toISOString() } }) });
    await storage.createRun({ meta: createMeta({ cloudRunId: before, overrides: { expiresAt: "2026-01-06T23:59:59.000Z" } }) });
    await storage.createRun({ meta: createMeta({ cloudRunId: after, overrides: { expiresAt: "2026-01-07T00:00:00.001Z" } }) });

    const expired = await storage.listExpired({ now: NOW });
    assert.deepEqual(new Set(expired), new Set([at, before]));
  });

  it("deletes the run folder and its idempotency entries", async (t) => {
    const { dataDir, storage } = await createFixture(t);
    const cloudRunId = newCloudRunId();
    const idempotencyKey = `attempt-${randomUUID()}`;

    await storage.createRun({ meta: createMeta({ cloudRunId }) });
    await storage.putFile({ cloudRunId, area: "run", localRunId: "run-local-1", path: "run.json", bytes: encode("{}") });
    await storage.recordIdempotencyKey({ repositoryId: "1002", idempotencyKey, cloudRunId });

    await storage.deleteRun({ cloudRunId });

    assert.equal(await storage.readMeta({ cloudRunId }), null);
    assert.equal(await pathExists({ path: join(dataDir, "cloud-runs", cloudRunId) }), false);
    assert.equal(await storage.findByIdempotencyKey({ repositoryId: "1002", idempotencyKey }), null);
    assert.deepEqual(await storage.listReceipts({ cloudRunId }), []);
  });

  it("resolves stored artifacts and refuses symlinks that leave the run", async (t) => {
    const { dataDir, storage } = await createFixture(t);
    const cloudRunId = newCloudRunId();
    await storage.createRun({ meta: createMeta({ cloudRunId }) });
    await storage.putFile({ cloudRunId, area: "artifact", localRunId: null, path: "reports/index.html", bytes: encode("<html></html>") });

    const resolved = await storage.resolveArtifact({ cloudRunId, path: "reports/index.html" });
    assert.ok(resolved !== null);
    assert.equal(isAbsolute(resolved), true);
    assert.equal(await readFile(resolved, "utf8"), "<html></html>");

    assert.equal(await storage.resolveArtifact({ cloudRunId, path: "missing.html" }), null);
    await assert.rejects(storage.resolveArtifact({ cloudRunId, path: "../meta.json" }), (error: unknown) => isUnsafePath(error));

    const outside = join(dataDir, "outside.txt");
    await writeFile(outside, "outside");
    const artifacts = join(dataDir, "cloud-runs", cloudRunId, "artifacts");
    if (process.platform === "win32") {
      return;
    }
    await symlink(outside, join(artifacts, "escape.html"));
    await assert.rejects(storage.resolveArtifact({ cloudRunId, path: "escape.html" }), (error: unknown) => isUnsafePath(error));
  });

  it("refuses uploads through a symlinked run or artifact folder", async (t) => {
    const { dataDir, storage } = await createFixture(t);
    const cloudRunId = newCloudRunId();
    await storage.createRun({ meta: createMeta({ cloudRunId }) });
    const outside = join(dataDir, "outside");
    await mkdir(outside, { recursive: true });
    const runsRoot = join(dataDir, "cloud-runs", cloudRunId, "runs");
    await mkdir(runsRoot, { recursive: true });
    if (process.platform === "win32") {
      return;
    }

    await symlink(outside, join(runsRoot, "run-local-1"));
    await assert.rejects(
      storage.putFile({ cloudRunId, area: "run", localRunId: "run-local-1", path: "run.json", bytes: encode("x") }),
      (error: unknown) => isUnsafePath(error),
    );
    assert.equal(await pathExists({ path: join(outside, "run.json") }), false);

    await rm(runsRoot, { recursive: true, force: true });
    await symlink(outside, join(dataDir, "cloud-runs", cloudRunId, "artifacts"));
    await assert.rejects(storage.resolveArtifact({ cloudRunId, path: "report.html" }), (error: unknown) => isUnsafePath(error));
  });

  it("returns the cloud run's runs root and validates the id", async (t) => {
    const { dataDir, storage } = await createFixture(t);
    const cloudRunId = newCloudRunId();

    assert.equal(await storage.localRunsRoot({ cloudRunId }), join(dataDir, "cloud-runs", cloudRunId, "runs"));
    await assert.rejects(storage.localRunsRoot({ cloudRunId: "../../etc" as CloudRunId }), (error: unknown) => isZodError(error));
  });
});

describe("startRetentionSweeper", () => {
  it("deletes only expired runs and logs the count", async (t) => {
    const { storage } = await createFixture(t);
    const expired = newCloudRunId();
    const fresh = newCloudRunId();
    await storage.createRun({ meta: createMeta({ cloudRunId: expired, overrides: { expiresAt: EXPIRES_EARLIER } }) });
    await storage.createRun({ meta: createMeta({ cloudRunId: fresh, overrides: { expiresAt: EXPIRES_LATER } }) });

    const logs: string[] = [];
    const sweeper = startRetentionSweeper({
      storage,
      intervalMs: 60_000,
      now: () => NOW,
      log: (message) => logs.push(message),
    });
    t.after(() => {
      sweeper.stop();
    });

    await waitFor({ check: async () => (await storage.readMeta({ cloudRunId: expired })) === null });
    assert.equal((await storage.readMeta({ cloudRunId: fresh }))?.cloudRunId, fresh);
    assert.ok(logs.includes("[retention] deleted 1 expired run(s)"));
  });

  it("logs a failed run and still deletes the rest", async (t) => {
    const { dataDir } = await createFixture(t);
    const failing = newCloudRunId();
    const deletable = newCloudRunId();
    const storage = new FailingDeleteStorage({ dataDir, failingCloudRunId: failing });
    await storage.createRun({ meta: createMeta({ cloudRunId: failing, overrides: { expiresAt: EXPIRES_EARLIER } }) });
    await storage.createRun({ meta: createMeta({ cloudRunId: deletable, overrides: { expiresAt: EXPIRES_EARLIER } }) });

    const logs: string[] = [];
    const sweeper = startRetentionSweeper({
      storage,
      intervalMs: 60_000,
      now: () => NOW,
      log: (message) => logs.push(message),
    });
    t.after(() => {
      sweeper.stop();
    });

    await waitFor({ check: async () => logs.includes("[retention] deleted 1 expired run(s)") });
    assert.notEqual(await storage.readMeta({ cloudRunId: failing }), null);
    assert.equal(await storage.readMeta({ cloudRunId: deletable }), null);
    assert.ok(logs.includes(`[retention] failed to delete ${failing}: simulated delete failure`));
  });

  it("stops sweeping after stop", async (t) => {
    const { storage } = await createFixture(t);
    const sweeper = startRetentionSweeper({
      storage,
      intervalMs: 5,
      now: () => NOW,
      log: () => {
        // no-op
      },
    });
    sweeper.stop();
    await sleep({ ms: 20 });

    const cloudRunId = newCloudRunId();
    await storage.createRun({ meta: createMeta({ cloudRunId, overrides: { expiresAt: EXPIRES_EARLIER } }) });
    await sleep({ ms: 50 });
    assert.notEqual(await storage.readMeta({ cloudRunId }), null);
  });
});
