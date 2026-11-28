import assert from "node:assert/strict";
import { createServer } from "node:net";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { checkAppInstance, startAppInstance, stopAppInstance } from "./app-instance";
import type { StartAppInstanceParams } from "./app-instance";
import { createTestRepo } from "./test-repo";
import type { TestRepo } from "./test-repo";
import { createWorktree } from "./worktree";

const SERVER = `import { createServer } from "node:http";
const port = Number(process.argv[2]);
createServer((_, response) => response.end("ok")).listen({ port, host: "127.0.0.1", exclusive: true });
process.on("SIGTERM", () => process.exit(0));
`;

let current: TestRepo | null = null;

afterEach(() => {
  if (current !== null) {
    rmSync(current.repoPath, { recursive: true, force: true });
    current = null;
  }
});

async function prepare(): Promise<{ repo: TestRepo; params: StartAppInstanceParams }> {
  const repo = createTestRepo({ files: { "server.mjs": SERVER } });
  current = repo;
  const created = await createWorktree({ journal: repo.journal, repoPath: repo.repoPath, runId: "r1", name: "baseline-SN-1", kind: "baseline-disposable", bugId: "SN-1", commitSha: repo.commitSha, now: () => new Date() });
  assert.ok(created.ok);
  const worktreePath = created.ok ? created.path : "";
  return {
    repo,
    params: {
      journal: repo.journal,
      repoPath: repo.repoPath,
      worktreePath,
      startCommand: "node server.mjs {port}",
      portBinding: { kind: "placeholder" },
      role: "baseline",
      label: "baseline-SN-1",
      bugId: "SN-1",
      fixture: null,
      excludedPorts: [],
      startupTimeoutMs: 15_000,
      signal: new AbortController().signal,
      now: () => new Date(),
    },
  };
}

describe("startAppInstance", () => {
  it("starts in the worktree, proves identity, stops idempotently and frees the port", async () => {
    const { repo, params } = await prepare();
    const started = await startAppInstance(params);
    assert.ok(started.ok);
    if (!started.ok) return;
    assert.equal((await checkAppInstance({ journal: repo.journal, handle: started.handle })).healthy, true);
    assert.deepEqual(await stopAppInstance({ journal: repo.journal, handle: started.handle, now: () => new Date() }), { stopped: true });
    assert.deepEqual(await stopAppInstance({ journal: repo.journal, handle: started.handle, now: () => new Date() }), { stopped: true });
    assert.equal(repo.journal.snapshot().processes.length, 0);
    assert.equal((await checkAppInstance({ journal: repo.journal, handle: started.handle })).healthy, false);
  });

  it("fails on a busy port without starting anything, and never uses protected ports", async () => {
    const { repo, params } = await prepare();
    const foreign = createServer();
    await new Promise<void>((resolve) => foreign.listen(0, "127.0.0.1", resolve));
    const address = foreign.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    try {
      const busy = await startAppInstance({ ...params, requestedPort: port });
      assert.equal(busy.ok === false && busy.code, "port-in-use");
      const protectedPort = await startAppInstance({ ...params, requestedPort: 5180 });
      assert.equal(protectedPort.ok === false && protectedPort.code, "port-protected");
      assert.equal(repo.journal.snapshot().processes.length, 0);
    } finally {
      foreign.close();
    }
  });

  it("refuses a start command without {port} unless PORT binding was proven", async () => {
    const { params } = await prepare();
    writeFileSync(join(params.worktreePath, "noop"), "");
    const refused = await startAppInstance({ ...params, startCommand: "node server.mjs 1" });
    assert.equal(refused.ok === false && refused.code, "port-placeholder-missing");
  });

  it("refuses new instances once the budget is used or the run is cancelled", async () => {
    const { params } = await prepare();
    const cancelled = new AbortController();
    cancelled.abort();
    const refused = await startAppInstance({ ...params, signal: cancelled.signal });
    assert.equal(refused.ok === false && refused.code, "run-cancelled");
    const budget = await startAppInstance({ ...params, maxLiveInstances: 0 });
    assert.equal(budget.ok === false && budget.code, "instance-budget-exhausted");
  });
});
