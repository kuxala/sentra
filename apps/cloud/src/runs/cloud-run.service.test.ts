/// <reference types="node" />
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, before, describe, it } from "node:test";
import type { Stats } from "node:fs";
import { PlansConfigSchema } from "@sentra/contracts";
import type {
  CloudRunId,
  CloudRunMeta,
  GithubIdentity,
  PlansConfig,
  RunGrant,
  RunStartRequest,
  UploadManifest,
  UploadReceipt,
} from "@sentra/contracts";
import { DiskRunStorage } from "../storage/disk-run-storage";
import { UsageRepository } from "../usage/usage.repository";
import { UsageService } from "../usage/usage.service";
import { CloudRunService } from "./cloud-run.service";
import type {
  CloudRunError,
  CloudRunErrorCode,
  CompleteRunResult,
  PutFileResult,
  StartCloudRunResult,
} from "./cloud-run.service";

const OWNER_ID = "42";
const REPOSITORY_ID = "1001";
const PLANS_URL = new URL("../../config/plans.json", import.meta.url);
const NOW = new Date("2026-11-15T12:00:00.000Z");
const LOCAL_RUN_ID = "2026-11-15-demo";

let plans: PlansConfig;

before(async () => {
  const text = await readFile(PLANS_URL, "utf8");
  plans = PlansConfigSchema.parse(JSON.parse(text));
});

interface Harness {
  dataDir: string;
  storage: DiskRunStorage;
  usage: UsageService;
  service: CloudRunService;
  setNow: (date: Date) => void;
}

interface CreateHarnessParams {
  plans?: PlansConfig;
  aiConfigured?: boolean;
}

let harnesses: Harness[] = [];

async function createHarness({ plans: customPlans, aiConfigured = false }: CreateHarnessParams = {}): Promise<Harness> {
  const dataDir = await mkdtemp(join(tmpdir(), "sentra-cloud-runs-"));
  const storage = new DiskRunStorage({ dataDir });
  let clock = new Date(NOW);
  const usage = new UsageService({
    repository: new UsageRepository({ dataDir }),
    plans: customPlans ?? plans,
    now: () => clock,
  });
  let counter = 0;
  const service = new CloudRunService({
    storage,
    usage,
    plans: customPlans ?? plans,
    publicUrl: "https://cloud.test",
    aiConfigured,
    now: () => clock,
    randomId: () => {
      counter += 1;
      return counter.toString(16).padStart(24, "0");
    },
  });
  const harness: Harness = {
    dataDir,
    storage,
    usage,
    service,
    setNow: (date: Date) => {
      clock = date;
    },
  };
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses) {
    await rm(harness.dataDir, { recursive: true, force: true });
  }
  harnesses = [];
});

function identity(overrides: Partial<GithubIdentity> = {}): GithubIdentity {
  return {
    repository: "sentra/app",
    repositoryId: REPOSITORY_ID,
    repositoryOwner: "sentra",
    repositoryOwnerId: OWNER_ID,
    repositoryVisibility: "public",
    ref: "refs/pull/7/merge",
    sha: "a".repeat(40),
    eventName: "pull_request",
    workflowRunId: "9001",
    actor: "sentra-user",
    ...overrides,
  };
}

function startRequest(overrides: Partial<RunStartRequest> = {}): RunStartRequest {
  return {
    idempotencyKey: "9001-1-push",
    kind: "test",
    trigger: "push",
    headSha: "a".repeat(40),
    prNumber: 7,
    requestedProfiles: ["desktop-baseline"],
    requestedSlots: 2,
    wantsAi: false,
    cliVersion: "0.1.0",
    ...overrides,
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function bytesOf(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "utf8"));
}

function expectGrant(result: StartCloudRunResult): RunGrant {
  if (result.status !== "granted") {
    assert.fail(`expected granted, got ${result.status}`);
  }
  return result.grant;
}

function expectPutOk(result: PutFileResult): UploadReceipt {
  if (result.status !== "ok") {
    assert.fail(`expected ok, got ${result.code}: ${result.message}`);
  }
  return result.receipt;
}

function expectCompleteOk(result: CompleteRunResult): Extract<CompleteRunResult, { status: "ok" }> {
  if (result.status !== "ok") {
    assert.fail(`expected ok, got ${result.code}: ${result.message}`);
  }
  return result;
}

function expectError(result: PutFileResult | CompleteRunResult, code: CloudRunErrorCode): CloudRunError {
  if (result.status !== "error") {
    assert.fail(`expected error ${code}, got ${result.status}`);
  }
  assert.equal(result.code, code, `unexpected error code: ${result.message}`);
  return result;
}

interface UploadFixture {
  meta: CloudRunMeta;
  runJson: UploadReceipt;
  report: UploadReceipt;
}

interface UploadCompleteRunParams {
  harness: Harness;
  identity: GithubIdentity;
  cloudRunId: CloudRunId;
  localRunId?: string;
}

async function uploadCompleteRun({
  harness,
  identity: uploader,
  cloudRunId,
  localRunId = LOCAL_RUN_ID,
}: UploadCompleteRunParams): Promise<UploadFixture> {
  const runJsonBytes = bytesOf('{"runId":"2026-11-15-demo"}');
  const runJsonResult = await harness.service.putFile({
    identity: uploader,
    cloudRunId,
    area: "run",
    localRunId,
    path: "run.json",
    bytes: runJsonBytes,
    declaredSha256: sha256(runJsonBytes),
  });
  const runJson = expectPutOk(runJsonResult);

  const reportBytes = bytesOf("<html>report</html>");
  const reportResult = await harness.service.putFile({
    identity: uploader,
    cloudRunId,
    area: "artifact",
    localRunId: null,
    path: "report.html",
    bytes: reportBytes,
    declaredSha256: sha256(reportBytes),
  });
  const report = expectPutOk(reportResult);

  const meta = await harness.storage.readMeta({ cloudRunId });
  assert.ok(meta !== null, "meta must exist after start");
  return { meta, runJson, report };
}

interface ManifestForParams {
  localRunId?: string;
  files: UploadReceipt[];
  reportPath?: string | null;
  replayPath?: string | null;
}

function manifestFor({
  localRunId = LOCAL_RUN_ID,
  files,
  reportPath = null,
  replayPath = null,
}: ManifestForParams): UploadManifest {
  return { localRunId, files, reportPath, replayPath };
}

interface StatOrNullParams {
  path: string;
}

/** `stat` with ENOENT as null; any other failure is a real test failure. */
async function statOrNull({ path }: StatOrNullParams): Promise<Stats | null> {
  try {
    return await stat(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

interface RunFilePathParams {
  harness: Harness;
  cloudRunId: CloudRunId;
  localRunId: string;
  path: string;
}

async function runFilePath({ harness, cloudRunId, localRunId, path }: RunFilePathParams): Promise<string> {
  return join(await harness.storage.localRunsRoot({ cloudRunId }), localRunId, path);
}

describe("CloudRunService start", () => {
  it("grants a run, counts one run, and replays the same idempotency key without counting again", async () => {
    const harness = await createHarness();
    const request = startRequest();

    const first = expectGrant(await harness.service.start({ identity: identity(), request }));
    assert.match(first.cloudRunId, /^c[0-9a-f]{24}$/);
    assert.equal(first.status, "granted");
    assert.equal(first.usage.runsUsed, 1);
    assert.deepEqual(first.grantedProfiles, ["desktop-baseline"]);
    assert.deepEqual(first.droppedProfiles, []);
    assert.equal(first.grantedSlots, 2);
    assert.deepEqual(first.ai, { allowed: false, reason: "AI not requested" });
    assert.equal(first.dashboardUrl, `https://cloud.test/r/${first.cloudRunId}`);
    assert.deepEqual(first.uploadLimits, plans.uploadLimits);
    assert.equal(first.expiresAt, "2026-11-22T12:00:00.000Z");

    const replay = expectGrant(await harness.service.start({ identity: identity(), request }));
    assert.equal(replay.cloudRunId, first.cloudRunId);
    assert.equal(replay.usage.runsUsed, 1);

    const stored = await harness.storage.readMeta({ cloudRunId: first.cloudRunId });
    assert.equal(stored?.status, "uploading");
    assert.equal(stored?.plan, "free");
    assert.equal(stored?.prNumber, 7);
    assert.deepEqual(stored?.repositoryId, REPOSITORY_ID);
    assert.equal(stored?.idempotencyKey, request.idempotencyKey);
  });

  it("refuses the 51st free run of the month with over-quota", async () => {
    const harness = await createHarness();
    const limit = plans.tiers.free.runsPerMonth;
    assert.ok(limit !== null);

    for (let index = 0; index < limit; index += 1) {
      expectGrant(
        await harness.service.start({
          identity: identity(),
          request: startRequest({ idempotencyKey: `run-${index}` }),
        }),
      );
    }
    const refused = await harness.service.start({
      identity: identity(),
      request: startRequest({ idempotencyKey: "one-too-many" }),
    });
    assert.equal(refused.status, "over-quota");
    if (refused.status !== "over-quota") {
      assert.fail("expected over-quota");
    }
    assert.equal(refused.quota, "runs");
    assert.equal(refused.usage.runsUsed, limit);
  });

  it("does not count a reply-only run and never refuses it for the run quota", async () => {
    const harness = await createHarness();
    const limit = plans.tiers.free.runsPerMonth;
    assert.ok(limit !== null);

    const reply = expectGrant(
      await harness.service.start({
        identity: identity(),
        request: startRequest({ kind: "reply", idempotencyKey: "reply-0" }),
      }),
    );
    assert.equal(reply.usage.runsUsed, 0);

    for (let index = 0; index < limit; index += 1) {
      expectGrant(
        await harness.service.start({
          identity: identity(),
          request: startRequest({ idempotencyKey: `run-${index}` }),
        }),
      );
    }
    const overQuotaReply = expectGrant(
      await harness.service.start({
        identity: identity(),
        request: startRequest({ kind: "reply", idempotencyKey: "reply-1" }),
      }),
    );
    assert.equal(overQuotaReply.usage.runsUsed, limit);
    const summary = await harness.service.usageSummary({ identity: identity() });
    assert.equal(summary.runsUsed, limit);
  });

  it("cuts profiles to the plan maximum and lists the dropped ones in request order", async () => {
    const tiny = withLimits({ maxProfiles: 2 });
    const harness = await createHarness({ plans: tiny });

    const grant = expectGrant(
      await harness.service.start({
        identity: identity(),
        request: startRequest({
          requestedProfiles: ["desktop-baseline", "mobile-layout", "slow-connection"],
        }),
      }),
    );
    assert.deepEqual(grant.grantedProfiles, ["desktop-baseline", "mobile-layout"]);
    assert.deepEqual(grant.droppedProfiles, ["slow-connection"]);
  });

  it("caps requested browser slots at the plan maximum", async () => {
    const harness = await createHarness();
    const grant = expectGrant(
      await harness.service.start({ identity: identity(), request: startRequest({ requestedSlots: 9 }) }),
    );
    assert.equal(grant.grantedSlots, plans.tiers.free.maxBrowserSlots);
  });

  it("refuses AI when the server has no model configured", async () => {
    const harness = await createHarness({ aiConfigured: false });
    const grant = expectGrant(
      await harness.service.start({ identity: identity(), request: startRequest({ wantsAi: true }) }),
    );
    assert.deepEqual(grant.ai, { allowed: false, reason: "AI is not configured on this server" });
  });

  it("allows AI when the server is configured and the budget is free", async () => {
    const harness = await createHarness({ aiConfigured: true });
    const grant = expectGrant(
      await harness.service.start({ identity: identity(), request: startRequest({ wantsAi: true }) }),
    );
    assert.deepEqual(grant.ai, { allowed: true, reason: null });
  });

  it("marks a reply-only run and refuses uploads to it", async () => {
    const harness = await createHarness();
    const grant = expectGrant(
      await harness.service.start({ identity: identity(), request: startRequest({ kind: "reply" }) }),
    );
    const stored = await harness.storage.readMeta({ cloudRunId: grant.cloudRunId });
    assert.equal(stored?.status, "reply-only");

    const result = await harness.service.putFile({
      identity: identity(),
      cloudRunId: grant.cloudRunId,
      area: "run",
      localRunId: LOCAL_RUN_ID,
      path: "run.json",
      bytes: bytesOf("{}"),
      declaredSha256: sha256(bytesOf("{}")),
    });
    expectError(result, "run_not_uploading");
  });
});

describe("CloudRunService putFile", () => {
  it("stores a file and returns its receipt", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const bytes = bytesOf('{"runId":"2026-11-15-demo"}');

    const receipt = expectPutOk(
      await harness.service.putFile({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        area: "run",
        localRunId: LOCAL_RUN_ID,
        path: "run.json",
        bytes,
        declaredSha256: sha256(bytes),
      }),
    );
    assert.equal(receipt.area, "run");
    assert.equal(receipt.path, "run.json");
    assert.equal(receipt.bytes, bytes.byteLength);
    assert.equal(receipt.sha256, sha256(bytes));

    const receipts = await harness.storage.listReceipts({ cloudRunId: grant.cloudRunId });
    assert.deepEqual(receipts, [receipt]);
  });

  it("deletes the stored file and refuses a checksum mismatch", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const bytes = bytesOf("report");

    const result = await harness.service.putFile({
      identity: identity(),
      cloudRunId: grant.cloudRunId,
      area: "artifact",
      localRunId: null,
      path: "report.html",
      bytes,
      declaredSha256: "0".repeat(64),
    });
    const error = expectError(result, "checksum_mismatch");
    assert.match(error.message, /report\.html/);
    assert.deepEqual(await harness.storage.listReceipts({ cloudRunId: grant.cloudRunId }), []);
    assert.equal(
      await harness.storage.resolveArtifact({ cloudRunId: grant.cloudRunId, path: "report.html" }),
      null,
    );
  });

  it("refuses a file above maxFileBytes", async () => {
    const small = withLimits({ maxFileBytes: 4 });
    const harness = await createHarness({ plans: small });
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const bytes = bytesOf("12345");

    const result = await harness.service.putFile({
      identity: identity(),
      cloudRunId: grant.cloudRunId,
      area: "run",
      localRunId: LOCAL_RUN_ID,
      path: "run.json",
      bytes,
      declaredSha256: sha256(bytes),
    });
    expectError(result, "file_too_large");
    assert.deepEqual(await harness.storage.listReceipts({ cloudRunId: grant.cloudRunId }), []);
  });

  it("refuses an upload above maxTotalBytes and above maxFiles", async () => {
    const small = withLimits({ maxFileBytes: 10, maxTotalBytes: 20, maxFiles: 2 });
    const harness = await createHarness({ plans: small });
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const ten = bytesOf("0123456789");

    for (const path of ["a.json", "b.json"]) {
      expectPutOk(
        await harness.service.putFile({
          identity: identity(),
          cloudRunId: grant.cloudRunId,
          area: "artifact",
          localRunId: null,
          path,
          bytes: ten,
          declaredSha256: sha256(ten),
        }),
      );
    }

    const overBytes = await harness.service.putFile({
      identity: identity(),
      cloudRunId: grant.cloudRunId,
      area: "artifact",
      localRunId: null,
      path: "c.json",
      bytes: ten,
      declaredSha256: sha256(ten),
    });
    expectError(overBytes, "upload_too_large");

    const four = withLimits({ maxFileBytes: 10, maxTotalBytes: 1000, maxFiles: 2 });
    const fileHarness = await createHarness({ plans: four });
    const fileGrant = expectGrant(
      await fileHarness.service.start({ identity: identity(), request: startRequest() }),
    );
    for (const path of ["a.json", "b.json"]) {
      expectPutOk(
        await fileHarness.service.putFile({
          identity: identity(),
          cloudRunId: fileGrant.cloudRunId,
          area: "artifact",
          localRunId: null,
          path,
          bytes: bytesOf("x"),
          declaredSha256: sha256(bytesOf("x")),
        }),
      );
    }
    const overFiles = await fileHarness.service.putFile({
      identity: identity(),
      cloudRunId: fileGrant.cloudRunId,
      area: "artifact",
      localRunId: null,
      path: "c.json",
      bytes: bytesOf("x"),
      declaredSha256: sha256(bytesOf("x")),
    });
    expectError(overFiles, "upload_too_large");
  });

  it("refuses another repository's identity without revealing that the run exists", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const intruder = identity({ repository: "other/app", repositoryId: "9999" });

    const error = expectError(
      await harness.service.putFile({
        identity: intruder,
        cloudRunId: grant.cloudRunId,
        area: "run",
        localRunId: LOCAL_RUN_ID,
        path: "run.json",
        bytes: bytesOf("{}"),
        declaredSha256: sha256(bytesOf("{}")),
      }),
      "forbidden_repository",
    );
    assert.equal(error.message, "Run not found.");

    const completeError = expectError(
      await harness.service.complete({
        identity: intruder,
        cloudRunId: grant.cloudRunId,
        manifest: manifestFor({ files: [] }),
      }),
      "forbidden_repository",
    );
    assert.equal(completeError.message, "Run not found.");
  });

  it("refuses an unknown cloud run id", async () => {
    const harness = await createHarness();
    const result = await harness.service.putFile({
      identity: identity(),
      cloudRunId: "c000000000000000000000000",
      area: "run",
      localRunId: LOCAL_RUN_ID,
      path: "run.json",
      bytes: bytesOf("{}"),
      declaredSha256: sha256(bytesOf("{}")),
    });
    expectError(result, "run_not_found");
  });

  it("maps a raw percent sign in the path to unsafe_path", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    expectError(
      await harness.service.putFile({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        area: "artifact",
        localRunId: null,
        path: "report%20.html",
        bytes: bytesOf("<html></html>"),
        declaredSha256: sha256(bytesOf("<html></html>")),
      }),
      "unsafe_path",
    );
  });

  it("fixes the run folder on the first run-area upload and refuses a second one", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const uploaded = await uploadCompleteRun({
      harness,
      identity: identity(),
      cloudRunId: grant.cloudRunId,
      localRunId: "run-a",
    });

    const stored = await harness.storage.readMeta({ cloudRunId: grant.cloudRunId });
    assert.equal(stored?.localRunId, "run-a");

    const bytes = bytesOf("{}");
    const error = expectError(
      await harness.service.putFile({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        area: "run",
        localRunId: "run-b",
        path: "summary.json",
        bytes,
        declaredSha256: sha256(bytes),
      }),
      "manifest_mismatch",
    );
    assert.match(error.message, /run-a/);

    const receipts = await harness.storage.listReceipts({ cloudRunId: grant.cloudRunId });
    assert.deepEqual(
      receipts.map((receipt) => `${receipt.area}:${receipt.path}`).sort(),
      ["artifact:report.html", "run:run.json"],
    );
    assert.equal(uploaded.runJson.path, "run.json");
  });
});

describe("CloudRunService complete", () => {
  it("marks the run ready and answers the hosted URLs", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const uploaded = await uploadCompleteRun({ harness, identity: identity(), cloudRunId: grant.cloudRunId });

    const completed = expectCompleteOk(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        manifest: manifestFor({
          files: [uploaded.runJson, uploaded.report],
          reportPath: "report.html",
        }),
      }),
    );
    assert.equal(completed.complete.cloudRunId, grant.cloudRunId);
    assert.equal(completed.complete.dashboardUrl, `https://cloud.test/r/${grant.cloudRunId}`);
    assert.equal(
      completed.complete.reportUrl,
      `https://cloud.test/a/${grant.cloudRunId}/report.html`,
    );
    assert.equal(completed.complete.replayUrl, null);

    const stored = await harness.storage.readMeta({ cloudRunId: grant.cloudRunId });
    assert.equal(stored?.status, "ready");
    assert.equal(stored?.localRunId, LOCAL_RUN_ID);
    assert.equal(stored?.totalBytes, uploaded.runJson.bytes + uploaded.report.bytes);
    assert.equal(stored?.completedAt, NOW.toISOString());

    const again = expectCompleteOk(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        manifest: manifestFor({
          files: [uploaded.runJson, uploaded.report],
          reportPath: "report.html",
        }),
      }),
    );
    assert.deepEqual(again.complete, completed.complete);
  });

  it("refuses a manifest entry with no matching upload", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const uploaded = await uploadCompleteRun({ harness, identity: identity(), cloudRunId: grant.cloudRunId });
    const ghost: UploadReceipt = { area: "artifact", path: "missing.html", bytes: 3, sha256: "1".repeat(64) };

    const error = expectError(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        manifest: manifestFor({ files: [uploaded.runJson, ghost], reportPath: "missing.html" }),
      }),
      "manifest_mismatch",
    );
    assert.match(error.message, /missing\.html/);

    const stored = await harness.storage.readMeta({ cloudRunId: grant.cloudRunId });
    assert.equal(stored?.status, "uploading");
  });

  it("deletes receipts that the manifest does not list", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const uploaded = await uploadCompleteRun({ harness, identity: identity(), cloudRunId: grant.cloudRunId });

    const extraBytes = bytesOf("extra");
    expectPutOk(
      await harness.service.putFile({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        area: "artifact",
        localRunId: null,
        path: "extra.json",
        bytes: extraBytes,
        declaredSha256: sha256(extraBytes),
      }),
    );

    expectCompleteOk(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        manifest: manifestFor({ files: [uploaded.runJson, uploaded.report], reportPath: "report.html" }),
      }),
    );

    const receipts = await harness.storage.listReceipts({ cloudRunId: grant.cloudRunId });
    assert.deepEqual(
      receipts.map((receipt) => `${receipt.area}:${receipt.path}`).sort(),
      ["artifact:report.html", "run:run.json"],
    );
    assert.equal(
      await harness.storage.resolveArtifact({ cloudRunId: grant.cloudRunId, path: "extra.json" }),
      null,
    );
  });

  it("refuses a manifest whose run.json was never uploaded", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const reportBytes = bytesOf("<html>report</html>");
    const report = expectPutOk(
      await harness.service.putFile({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        area: "artifact",
        localRunId: null,
        path: "report.html",
        bytes: reportBytes,
        declaredSha256: sha256(reportBytes),
      }),
    );

    const error = expectError(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        manifest: manifestFor({ files: [report], reportPath: "report.html" }),
      }),
      "run_json_missing",
    );
    assert.match(error.message, /run\.json/);
  });

  it("refuses a report path that is not an artifact manifest entry", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const uploaded = await uploadCompleteRun({ harness, identity: identity(), cloudRunId: grant.cloudRunId });

    expectError(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        manifest: manifestFor({
          files: [uploaded.runJson, uploaded.report],
          reportPath: "run.json",
        }),
      }),
      "manifest_mismatch",
    );
  });

  it("refuses a manifest that omits run.json and keeps the uploaded run files", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const uploaded = await uploadCompleteRun({ harness, identity: identity(), cloudRunId: grant.cloudRunId });

    const error = expectError(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        manifest: manifestFor({ files: [uploaded.report], reportPath: "report.html" }),
      }),
      "run_json_missing",
    );
    assert.match(error.message, /run\.json/);

    const stored = await harness.storage.readMeta({ cloudRunId: grant.cloudRunId });
    assert.equal(stored?.status, "uploading");
    const runJsonPath = await runFilePath({
      harness,
      cloudRunId: grant.cloudRunId,
      localRunId: LOCAL_RUN_ID,
      path: "run.json",
    });
    assert.notEqual(await statOrNull({ path: runJsonPath }), null, "run.json must stay on disk");
    const receipts = await harness.storage.listReceipts({ cloudRunId: grant.cloudRunId });
    assert.ok(receipts.some((receipt) => receipt.area === "run" && receipt.path === "run.json"));
  });

  it("refuses a report path outside manifest.files and keeps the artifact", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const uploaded = await uploadCompleteRun({ harness, identity: identity(), cloudRunId: grant.cloudRunId });

    const error = expectError(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        manifest: manifestFor({ files: [uploaded.runJson], reportPath: "report.html" }),
      }),
      "manifest_mismatch",
    );
    assert.match(error.message, /report\.html/);

    const stored = await harness.storage.readMeta({ cloudRunId: grant.cloudRunId });
    assert.equal(stored?.status, "uploading");
    assert.notEqual(
      await harness.storage.resolveArtifact({ cloudRunId: grant.cloudRunId, path: "report.html" }),
      null,
      "the unlisted report must not be deleted",
    );
  });

  it("refuses a complete for a different local run id and removes the mismatched run files", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const uploaded = await uploadCompleteRun({
      harness,
      identity: identity(),
      cloudRunId: grant.cloudRunId,
      localRunId: "run-a",
    });

    const error = expectError(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        manifest: manifestFor({
          localRunId: "run-b",
          files: [uploaded.runJson, uploaded.report],
          reportPath: "report.html",
        }),
      }),
      "manifest_mismatch",
    );
    assert.match(error.message, /run-b/);

    const stored = await harness.storage.readMeta({ cloudRunId: grant.cloudRunId });
    assert.equal(stored?.status, "uploading");
    assert.equal(stored?.localRunId, "run-a");
    for (const localRunId of ["run-a", "run-b"]) {
      const path = await runFilePath({ harness, cloudRunId: grant.cloudRunId, localRunId, path: "run.json" });
      assert.equal(await statOrNull({ path }), null, `runs/${localRunId}/run.json must not exist`);
    }
    const receipts = await harness.storage.listReceipts({ cloudRunId: grant.cloudRunId });
    assert.deepEqual(
      receipts.map((receipt) => `${receipt.area}:${receipt.path}`),
      ["artifact:report.html"],
    );
  });

  it("refuses a ready run re-completed with only the local run id changed", async () => {
    const harness = await createHarness();
    const grant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const uploaded = await uploadCompleteRun({ harness, identity: identity(), cloudRunId: grant.cloudRunId });
    expectCompleteOk(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: grant.cloudRunId,
        manifest: manifestFor({ files: [uploaded.runJson, uploaded.report], reportPath: "report.html" }),
      }),
    );

    const result = await harness.service.complete({
      identity: identity(),
      cloudRunId: grant.cloudRunId,
      manifest: manifestFor({
        localRunId: "run-b",
        files: [uploaded.runJson, uploaded.report],
        reportPath: "report.html",
      }),
    });
    assert.equal(result.status, "error", "a changed localRunId must not answer 200");
    if (result.status !== "error") {
      assert.fail("expected an error");
    }
    assert.equal(result.code, "run_not_uploading");

    const stored = await harness.storage.readMeta({ cloudRunId: grant.cloudRunId });
    assert.equal(stored?.status, "ready");
    assert.equal(stored?.localRunId, LOCAL_RUN_ID);
  });
});

describe("CloudRunService latest", () => {
  it("returns the newest ready run of the PR and null for anything else", async () => {
    const harness = await createHarness();
    const firstGrant = expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));
    const firstUpload = await uploadCompleteRun({ harness, identity: identity(), cloudRunId: firstGrant.cloudRunId });
    harness.setNow(new Date("2026-11-15T13:00:00.000Z"));
    expectCompleteOk(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: firstGrant.cloudRunId,
        manifest: manifestFor({ files: [firstUpload.runJson, firstUpload.report], reportPath: "report.html" }),
      }),
    );

    harness.setNow(new Date("2026-11-15T14:00:00.000Z"));
    const secondGrant = expectGrant(
      await harness.service.start({
        identity: identity(),
        request: startRequest({ idempotencyKey: "9001-2-push", headSha: "b".repeat(40) }),
      }),
    );
    const secondUpload = await uploadCompleteRun({
      harness,
      identity: identity(),
      cloudRunId: secondGrant.cloudRunId,
    });
    harness.setNow(new Date("2026-11-15T15:00:00.000Z"));
    expectCompleteOk(
      await harness.service.complete({
        identity: identity(),
        cloudRunId: secondGrant.cloudRunId,
        manifest: manifestFor({ files: [secondUpload.runJson, secondUpload.report], reportPath: "report.html" }),
      }),
    );

    const latest = await harness.service.latest({ identity: identity(), prNumber: 7 });
    assert.equal(latest?.cloudRunId, secondGrant.cloudRunId);
    assert.equal(latest?.localRunId, LOCAL_RUN_ID);
    assert.equal(latest?.headSha, "b".repeat(40));
    assert.equal(latest?.dashboardUrl, `https://cloud.test/r/${secondGrant.cloudRunId}`);
    assert.equal(latest?.completedAt, "2026-11-15T15:00:00.000Z");

    assert.equal(await harness.service.latest({ identity: identity(), prNumber: 99 }), null);
    assert.equal(
      await harness.service.latest({
        identity: identity({ repository: "other/app", repositoryId: "9999" }),
        prNumber: 7,
      }),
      null,
    );
  });
});

describe("CloudRunService usageSummary", () => {
  it("returns the owner's plan and period without creating a run", async () => {
    const harness = await createHarness();
    expectGrant(await harness.service.start({ identity: identity(), request: startRequest() }));

    const summary = await harness.service.usageSummary({ identity: identity() });
    assert.equal(summary.plan, "free");
    assert.equal(summary.period, "2026-11");
    assert.equal(summary.runsUsed, 1);
  });
});

type WithLimitsParams = Partial<PlansConfig["uploadLimits"]> & { maxProfiles?: number };

/** The real plans file with a few upload and tier limits shrunk so a test stays small on disk. */
function withLimits(overrides: WithLimitsParams): PlansConfig {
  const { maxProfiles, ...uploadLimits } = overrides;
  return {
    ...plans,
    uploadLimits: { ...plans.uploadLimits, ...uploadLimits },
    tiers: {
      ...plans.tiers,
      free: { ...plans.tiers.free, ...(maxProfiles === undefined ? {} : { maxProfiles }) },
    },
  };
}
