import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HandTestFile } from "@sentra/contracts";
import { runScopeFor, testsForRun } from "./local-run";

/**
 * The decisions `runLocal` makes before it touches an app: which folder a run is scoped to, and which
 * tests it hands to plan compile.
 */

const CART_TEST: HandTestFile = { name: "FN-CART", profiles: ["desktop-baseline"], steps: [{ open: "/" }] };

describe("runScopeFor", () => {
  it("uses the git root in local mode", () => {
    assert.deepEqual(
      runScopeFor({ gitRoot: "/repo", cwd: "/repo/apps/web", targetMode: "local" }),
      { kind: "ok", repoPath: "/repo" },
    );
  });

  it("uses the git root in public mode too", () => {
    assert.deepEqual(
      runScopeFor({ gitRoot: "/repo", cwd: "/repo/apps/web", targetMode: "public" }),
      { kind: "ok", repoPath: "/repo" },
    );
  });

  it("uses the current folder for a public run without a git repository", () => {
    assert.deepEqual(
      runScopeFor({ gitRoot: null, cwd: "/plain/folder", targetMode: "public" }),
      { kind: "ok", repoPath: "/plain/folder" },
    );
  });

  it("still needs git for a local run without a git repository", () => {
    assert.deepEqual(runScopeFor({ gitRoot: null, cwd: "/plain/folder", targetMode: "local" }), { kind: "needs-git" });
  });
});

describe("testsForRun", () => {
  it("passes a repository with no test files an empty list, never an invented home test", () => {
    const planned = testsForRun({ tests: [], testsDir: "demo/tests" });

    assert.deepEqual(planned.tests, []);
    assert.match(planned.notice ?? "", /No tests in demo\/tests\//);
  });

  it("keeps the repository's own tests untouched", () => {
    const planned = testsForRun({ tests: [CART_TEST], testsDir: "demo/tests" });

    assert.deepEqual(planned.tests, [CART_TEST]);
    assert.equal(planned.notice, null);
  });
});
