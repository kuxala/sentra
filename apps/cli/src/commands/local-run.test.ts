import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BuiltInProfileId } from "@sentra/contracts";
import { buildBasicHomeTest, runScopeFor } from "./local-run";

/**
 * The two decisions `runLocal` makes before it touches an app: which folder a run is scoped to, and
 * which customer types the default home-page check may give to plan compile.
 */

const ALL_PROFILES: BuiltInProfileId[] = [
  "desktop-baseline",
  "mobile-layout",
  "slow-connection",
  "service-failure",
  "impatient-user",
];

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

describe("buildBasicHomeTest", () => {
  it("keeps only the profiles a home-page check can compile", () => {
    const test = buildBasicHomeTest({ profiles: ALL_PROFILES, readyPath: "/home" });

    assert.equal(test.name, "FN-HOME");
    assert.deepEqual(test.profiles, ["desktop-baseline", "mobile-layout", "slow-connection"]);
    assert.ok(!test.profiles.includes("impatient-user"), "impatient-user needs an explicit double-click action");
    assert.ok(!test.profiles.includes("service-failure"), "service-failure injects an API fault and needs a fixture");
    assert.deepEqual(test.steps, [{ open: "/home" }]);
  });

  it("falls back to the desktop profile when nothing requested can compile", () => {
    const test = buildBasicHomeTest({ profiles: ["impatient-user"], readyPath: "/" });

    assert.equal(test.name, "FN-HOME");
    assert.deepEqual(test.profiles, ["desktop-baseline"]);
    assert.deepEqual(test.steps, [{ open: "/" }]);
  });
});
