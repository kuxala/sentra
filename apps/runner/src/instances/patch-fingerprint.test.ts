import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { buildPatchDiff, computePatchFingerprint } from "./patch-fingerprint";
import { createTestRepo } from "./test-repo";
import type { TestRepo } from "./test-repo";

let current: TestRepo | null = null;

afterEach(() => {
  if (current !== null) {
    rmSync(current.repoPath, { recursive: true, force: true });
    current = null;
  }
});

describe("computePatchFingerprint", () => {
  it("is empty without changes and changes with tracked edits and new untracked source", async () => {
    current = createTestRepo({ files: { "src/a.js": "export const a = 1;\n" } });
    const { repoPath, commitSha } = current;
    const none = await computePatchFingerprint({ worktreePath: repoPath, recordedCommit: commitSha });
    assert.ok(none.ok && none.patch.empty);
    writeFileSync(join(repoPath, "src/a.js"), "export const a = 2;\n");
    const edited = await computePatchFingerprint({ worktreePath: repoPath, recordedCommit: commitSha });
    assert.ok(edited.ok);
    writeFileSync(join(repoPath, "src/new.js"), "export const n = 1;\n");
    const added = await computePatchFingerprint({ worktreePath: repoPath, recordedCommit: commitSha });
    assert.ok(added.ok && edited.ok);
    if (!added.ok || !edited.ok) return;
    assert.deepEqual(added.patch.changedFiles, ["src/a.js", "src/new.js"]);
    assert.notEqual(added.patch.fingerprint, edited.patch.fingerprint);
    writeFileSync(join(repoPath, "src/new.js"), "export const n = 2;\n");
    const changedAgain = await computePatchFingerprint({ worktreePath: repoPath, recordedCommit: commitSha });
    assert.ok(changedAgain.ok && changedAgain.patch.fingerprint !== added.patch.fingerprint);
  });

  it("lists every untracked file (only exclusions are .git, .sentra, node_modules, dist)", async () => {
    current = createTestRepo({ files: { "a.txt": "x\n" } });
    const { repoPath, commitSha } = current;
    writeFileSync(join(repoPath, "a.txt"), "y\n");
    const first = await computePatchFingerprint({ worktreePath: repoPath, recordedCommit: commitSha });
    writeFileSync(join(repoPath, "ignored.log"), "z\n");
    const second = await computePatchFingerprint({ worktreePath: repoPath, recordedCommit: commitSha });
    assert.ok(first.ok && second.ok);
    if (first.ok && second.ok) assert.deepEqual(second.patch.changedFiles, ["a.txt", "ignored.log"]);
  });
});

describe("buildPatchDiff", () => {
  it("includes untracked files as new files", async () => {
    current = createTestRepo({ files: { "a.txt": "x\n" } });
    const { repoPath, commitSha } = current;
    writeFileSync(join(repoPath, "a.txt"), "y\n");
    writeFileSync(join(repoPath, "b.txt"), "new\n");
    const diff = await buildPatchDiff({ worktreePath: repoPath, recordedCommit: commitSha });
    assert.ok(diff.ok);
    if (diff.ok) {
      assert.match(diff.diff, /diff --git a\/a\.txt b\/a\.txt/);
      assert.match(diff.diff, /new file mode[\s\S]*\+new/);
    }
  });
});
