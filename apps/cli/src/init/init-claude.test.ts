import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { findRepoOnlyMarkers } from "./claude-skill-rewrite";
import { resolveSkillSources, runInitClaude } from "./init-claude";

const VERSION = "9.8.7";
const createdRepos: string[] = [];

interface TempRepoParams {
  git: boolean;
}

function tempRepo({ git }: TempRepoParams): string {
  const repoPath = mkdtempSync(join(tmpdir(), "sentra-init-claude-"));
  createdRepos.push(repoPath);
  if (git) {
    mkdirSync(join(repoPath, ".git"));
  }
  return repoPath;
}

/** No bundled copy in this empty folder, so the sources are the checkout's. */
const sources = resolveSkillSources({ assetsDir: join(tmpdir(), "sentra-no-assets") });

afterEach(() => {
  for (const repoPath of createdRepos.splice(0)) {
    rmSync(repoPath, { recursive: true, force: true });
  }
});

describe("runInitClaude", () => {
  it("writes SKILL.md, the agent prompts and the repro contract, rewritten", () => {
    const repoPath = tempRepo({ git: true });
    const result = runInitClaude({ repoPath, force: false, sources, version: VERSION });
    assert.equal(result.kind, "written");
    const skillPath = join(repoPath, ".claude", "skills", "sentra");
    for (const name of ["SKILL.md", join("agents", "mapper.md"), join("repro", "README.md"), join("repro", "template.mjs.txt")]) {
      const text = readFileSync(join(skillPath, name), "utf8");
      assert.deepEqual(findRepoOnlyMarkers({ text }), [], name);
    }
    assert.ok(readFileSync(join(skillPath, "SKILL.md"), "utf8").includes(`npx sentra-qa@${VERSION} runner daemon start`));
    assert.ok(existsSync(join(skillPath, "reference", "run.ts.txt")));
    assert.ok(existsSync(join(skillPath, "repro", "context.ts.txt")));
  });

  it("leaves an existing folder unchanged without --force", () => {
    const repoPath = tempRepo({ git: true });
    const skillPath = join(repoPath, ".claude", "skills", "sentra");
    mkdirSync(skillPath, { recursive: true });
    writeFileSync(join(skillPath, "SKILL.md"), "mine", "utf8");
    const result = runInitClaude({ repoPath, force: false, sources, version: VERSION });
    assert.equal(result.kind, "exists");
    assert.equal(readFileSync(join(skillPath, "SKILL.md"), "utf8"), "mine");
  });

  it("replaces an existing folder with --force", () => {
    const repoPath = tempRepo({ git: true });
    const skillPath = join(repoPath, ".claude", "skills", "sentra");
    mkdirSync(skillPath, { recursive: true });
    writeFileSync(join(skillPath, "stale.md"), "old", "utf8");
    const result = runInitClaude({ repoPath, force: true, sources, version: VERSION });
    assert.equal(result.kind, "written");
    assert.equal(existsSync(join(skillPath, "stale.md")), false);
    assert.notEqual(readFileSync(join(skillPath, "SKILL.md"), "utf8"), "mine");
  });

  it("fails outside a git repository", () => {
    const repoPath = tempRepo({ git: false });
    const result = runInitClaude({ repoPath, force: false, sources, version: VERSION });
    assert.deepEqual(result, { kind: "failed", reason: "run this in the root of a git repository" });
  });
});
