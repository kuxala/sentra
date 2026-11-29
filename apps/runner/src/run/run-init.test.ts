import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { NO_GIT_COMMIT, NO_GIT_STATUS, RunRecordSchema, RunResourcesSchema } from "@sentra/contracts";
import type { RunConfig, RunnerRequest } from "@sentra/contracts";
import { BrowserPool } from "../browser/pool";
import { SessionManager } from "../browser/session-manager";
import { createTestRepo } from "../instances/test-repo";
import { RunManager } from "./run-manager";

type RunInitRequest = Extract<RunnerRequest, { command: "run init" }>;
type VisionFields = Pick<RunInitRequest, "visionUrl" | "visionUnavailableReason">;

const servers: Server[] = [];
const repoPaths: string[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
  for (const repoPath of repoPaths.splice(0)) {
    rmSync(repoPath, { recursive: true, force: true });
  }
});

/** An already-answering app: `run init` probes it and never starts a process, so the test stays offline. */
async function startAnsweringApp(): Promise<string> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("ok");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

interface InitFixture {
  runs: RunManager;
  repoPath: string;
  appUrl: string;
}

async function createFixture(): Promise<InitFixture> {
  const repo = createTestRepo({ files: { "README.md": "fixture\n" } });
  repoPaths.push(repo.repoPath);
  const appUrl = await startAnsweringApp();
  const pool = new BrowserPool();
  return { runs: new RunManager({ pool, sessions: new SessionManager(pool) }), repoPath: repo.repoPath, appUrl };
}

function initRequest({ fixture, name, vision }: { fixture: InitFixture; name: string; vision: VisionFields }): RunInitRequest {
  return {
    command: "run init",
    name,
    appUrl: fixture.appUrl,
    repoPath: fixture.repoPath,
    startCommand: "node server.mjs --port {port}",
    scope: { kind: "all" },
    mode: "report-only",
    agents: ["functional"],
    engines: ["chromium"],
    requestedBrowserSlots: 1,
    ...vision,
  };
}

/** Runs `run init` and returns the config persisted in `run.json`; the run is always abandoned afterwards. */
async function configWrittenByInit({ fixture, name, vision }: { fixture: InitFixture; name: string; vision: VisionFields }): Promise<RunConfig> {
  const outcome = await fixture.runs.init(initRequest({ fixture, name, vision }));
  try {
    assert.ok(outcome.ok, outcome.ok ? "" : `${outcome.error.code}: ${outcome.error.message}`);
    const record = RunRecordSchema.parse(JSON.parse(readFileSync(join(outcome.result.runFolder, "run.json"), "utf8")));
    return record.config;
  } finally {
    await fixture.runs.abandonActiveRun({ reason: "run-init test finished" });
  }
}

describe("run init vision config", () => {
  it("writes the vision URL the request carried into the run config", async () => {
    const fixture = await createFixture();
    const config = await configWrittenByInit({ fixture, name: "vision-url", vision: { visionUrl: "http://127.0.0.1:8099", visionUnavailableReason: null } });
    assert.equal(config.visionUrl, "http://127.0.0.1:8099");
    assert.equal(config.visionUnavailableReason, null);
  });

  it("records the unavailable reason the request carried while visionUrl stays null", async () => {
    const fixture = await createFixture();
    const config = await configWrittenByInit({ fixture, name: "vision-reason", vision: { visionUrl: null, visionUnavailableReason: "off" } });
    assert.equal(config.visionUrl, null);
    assert.equal(config.visionUnavailableReason, "off");
  });

  it("records both fields as null when the request carries neither", async () => {
    const fixture = await createFixture();
    const config = await configWrittenByInit({ fixture, name: "vision-absent", vision: {} });
    assert.equal(config.visionUrl, null);
    assert.equal(config.visionUnavailableReason, null);
  });
});

describe("run init for a public target", () => {
  it("writes an external binding and starts nothing, without contacting the live site", async () => {
    const fixture = await createFixture();
    const request: RunInitRequest = {
      ...initRequest({ fixture, name: "public-url", vision: {} }),
      appUrl: "https://example.com",
      targetMode: "public",
      startCommand: "",
      requestedBrowserSlots: 2,
      mode: "report-only",
    };
    const outcome = await fixture.runs.init(request);
    try {
      assert.ok(outcome.ok, outcome.ok ? "" : `${outcome.error.code}: ${outcome.error.message}`);
      const runFolder = outcome.result.runFolder;
      const record = RunRecordSchema.parse(JSON.parse(readFileSync(join(runFolder, "run.json"), "utf8")));
      assert.equal(record.config.targetMode, "public");
      assert.equal(record.config.allowWrites, false);
      assert.deepEqual(record.config.portBinding, { kind: "external" });
      // Nothing was probed or started: the journal owns no process and no port.
      const resources = RunResourcesSchema.parse(JSON.parse(readFileSync(join(runFolder, "resources.json"), "utf8")));
      assert.deepEqual(resources.processes, []);
      assert.deepEqual(resources.ports, []);
    } finally {
      await fixture.runs.abandonActiveRun({ reason: "public run-init test finished" });
    }
  });

  it("records a public run from a folder that is not a git repository", async () => {
    const repoPath = mkdtempSync(join(tmpdir(), "sentra-public-no-git-"));
    repoPaths.push(repoPath);
    const pool = new BrowserPool();
    const runs = new RunManager({ pool, sessions: new SessionManager(pool) });
    const request: RunInitRequest = {
      command: "run init",
      name: "public-no-git",
      appUrl: "https://example.com",
      repoPath,
      targetMode: "public",
      allowWrites: false,
      startCommand: "",
      scope: { kind: "all" },
      mode: "report-only",
      agents: ["functional"],
      engines: ["chromium"],
      requestedBrowserSlots: 2,
    };
    const outcome = await runs.init(request);
    try {
      assert.ok(outcome.ok, outcome.ok ? "" : `${outcome.error.code}: ${outcome.error.message}`);
      const runFolder = outcome.result.runFolder;
      const record = RunRecordSchema.parse(JSON.parse(readFileSync(join(runFolder, "run.json"), "utf8")));
      assert.equal(record.config.commitSha, NO_GIT_COMMIT);
      assert.equal(record.config.gitStatus, NO_GIT_STATUS);
      assert.equal(record.config.sourceFingerprint.includesTracked, false);
      assert.equal(record.config.sourceFingerprint.includesUntracked, false);
      assert.deepEqual(JSON.parse(readFileSync(join(runFolder, "source-manifest.json"), "utf8")), {});
      assert.equal(existsSync(join(repoPath, ".git")), false);
    } finally {
      await runs.abandonActiveRun({ reason: "public no-git run-init test finished" });
    }
  });
});
