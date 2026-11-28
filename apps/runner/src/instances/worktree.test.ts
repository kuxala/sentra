import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { createTestRepo, git } from "./test-repo";
import type { TestRepo } from "./test-repo";
import { createWorktree, removeDisposableWorktree } from "./worktree";

let current: TestRepo | null = null;

afterEach(() => {
  if (current !== null) {
    rmSync(current.repoPath, { recursive: true, force: true });
    current = null;
  }
});

const now = (): Date => new Date();

describe("createWorktree", () => {
  it("checks out the recorded commit and never copies dirty or untracked source", async () => {
    current = createTestRepo({ files: { "a.txt": "committed\n" } });
    const { repoPath, commitSha, journal } = current;
    writeFileSync(join(repoPath, "a.txt"), "dirty\n");
    writeFileSync(join(repoPath, "untracked.txt"), "secret\n");
    const created = await createWorktree({ journal, repoPath, runId: "r1", name: "baseline-SN-1", kind: "baseline-disposable", bugId: "SN-1", commitSha, now });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(readFileSync(join(created.path, "a.txt"), "utf8"), "committed\n");
    assert.equal(existsSync(join(created.path, "untracked.txt")), false);
    assert.equal(git({ cwd: created.path, args: ["rev-parse", "HEAD"] }), commitSha);
    assert.equal(git({ cwd: created.path, args: ["status", "--porcelain"] }), "");
    assert.equal(readFileSync(join(repoPath, "a.txt"), "utf8"), "dirty\n");
  });

  it("journals the worktree before use and refuses a duplicate or unsafe name", async () => {
    current = createTestRepo({ files: { "a.txt": "x\n" } });
    const { repoPath, commitSha, journal } = current;
    const params = { journal, repoPath, runId: "r1", kind: "fix" as const, bugId: "SN-1", commitSha, now };
    const first = await createWorktree({ ...params, name: "fix-SN-1" });
    assert.equal(first.ok, true);
    assert.equal(journal.snapshot().worktrees[0]?.retained, true);
    const second = await createWorktree({ ...params, name: "fix-SN-1" });
    assert.equal(second.ok === false && second.code, "worktree-exists");
    const unsafe = await createWorktree({ ...params, name: "../escape" });
    assert.equal(unsafe.ok === false && unsafe.code, "invalid-name");
  });

  it("links dependencies per entry, workspace packages back into the worktree, and skips tool caches", async () => {
    current = createTestRepo({
      files: { "package.json": "{}", "package-lock.json": "{}", "packages/lib/package.json": "{}", ".gitignore": "node_modules/\n" },
    });
    const { repoPath, commitSha, journal } = current;
    mkdirSync(join(repoPath, "node_modules", "foo"), { recursive: true });
    mkdirSync(join(repoPath, "node_modules", "@w"), { recursive: true });
    mkdirSync(join(repoPath, "node_modules", ".vite"));
    symlinkSync("../../packages/lib", join(repoPath, "node_modules", "@w", "lib"));
    const created = await createWorktree({ journal, repoPath, runId: "r1", name: "fix-SN-1", kind: "fix", bugId: "SN-1", commitSha, now });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const modules = join(created.path, "node_modules");
    assert.equal(lstatSync(modules).isSymbolicLink(), false);
    assert.equal(lstatSync(join(modules, "foo")).isSymbolicLink(), true);
    assert.equal(existsSync(join(modules, ".vite")), false);
    assert.equal(realpathSync(join(modules, "@w", "lib")), realpathSync(join(created.path, "packages", "lib")));
    assert.equal(git({ cwd: created.path, args: ["status", "--porcelain"] }), "");
  });

  it("links nothing when a dependency manifest is dirty", async () => {
    current = createTestRepo({ files: { "package.json": "{}", ".gitignore": "node_modules/\n" } });
    const { repoPath, commitSha, journal } = current;
    mkdirSync(join(repoPath, "node_modules", "foo"), { recursive: true });
    writeFileSync(join(repoPath, "package.json"), '{"changed":true}');
    const created = await createWorktree({ journal, repoPath, runId: "r1", name: "fix-SN-1", kind: "fix", bugId: "SN-1", commitSha, now });
    assert.equal(created.ok && created.dependencies.status, "incompatible");
    if (created.ok) assert.equal(existsSync(join(created.path, "node_modules")), false);
  });
});

describe("removeDisposableWorktree", () => {
  it("removes a journaled baseline worktree, keeps a fix worktree and is idempotent", async () => {
    current = createTestRepo({ files: { "a.txt": "x\n" } });
    const { repoPath, commitSha, journal } = current;
    const baseline = await createWorktree({ journal, repoPath, runId: "r1", name: "baseline-SN-1", kind: "baseline-disposable", bugId: "SN-1", commitSha, now });
    const fix = await createWorktree({ journal, repoPath, runId: "r1", name: "fix-SN-1", kind: "fix", bugId: "SN-1", commitSha, now });
    assert.ok(baseline.ok && fix.ok);
    if (!baseline.ok || !fix.ok) return;
    assert.deepEqual(await removeDisposableWorktree({ journal, repoPath, runId: "r1", path: baseline.path }), { removed: true });
    assert.equal(existsSync(baseline.path), false);
    assert.deepEqual(await removeDisposableWorktree({ journal, repoPath, runId: "r1", path: baseline.path }), { removed: true });
    const refused = await removeDisposableWorktree({ journal, repoPath, runId: "r1", path: fix.path });
    assert.equal(refused.removed, false);
    assert.equal(existsSync(fix.path), true);
  });
});
