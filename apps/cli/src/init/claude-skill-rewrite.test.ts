import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { REFERENCE_FILES, findRepoOnlyMarkers, rewriteSkillText, runnerInvocation } from "./claude-skill-rewrite";

const VERSION = "9.8.7";
const RUNNER = "npx sentra-qa@9.8.7 runner";
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const SKILL_DIR = join(REPO_ROOT, ".ai", "skills", "sentra");

interface SourceFile {
  name: string;
  text: string;
}

function realSkillFiles(): SourceFile[] {
  const agents = readdirSync(join(SKILL_DIR, "agents")).map((name) => join("agents", name));
  const skill = ["SKILL.md", ...agents].map((name) => ({ name, text: readFileSync(join(SKILL_DIR, name), "utf8") }));
  const references = REFERENCE_FILES.filter((file) => !file.sourcePath.startsWith("packages/")).map((file) => ({
    name: file.installedPath,
    text: readFileSync(join(REPO_ROOT, file.sourcePath), "utf8"),
  }));
  return [...skill, ...references];
}

describe("rewriteSkillText", () => {
  it("pins the runner invocation to the package version", () => {
    assert.equal(runnerInvocation({ version: VERSION }), RUNNER);
  });

  it("rewrites every sentra-runner call", () => {
    const text = "Run `sentra-runner table --runId <id>` then `sentra-runner run end`.";
    assert.equal(
      rewriteSkillText({ text, version: VERSION }),
      `Run \`${RUNNER} table --runId <id>\` then \`${RUNNER} run end\`.`,
    );
  });

  it("replaces the SENTRA_HOME bullet with the npx invocation", () => {
    const text = [
      "## Runner",
      "",
      "- Locate it via `SENTRA_HOME` (default `~/dev/personal/sentra`). Run from the repo under test: `npx tsx \"$SENTRA_HOME/apps/runner/src/cli.ts\" <command words>` (bin `sentra-runner`). Start from the repo root: `sentra-runner daemon start`.",
      "- Reply is a JSON envelope.",
    ].join("\n");
    const rewritten = rewriteSkillText({ text, version: VERSION });
    assert.deepEqual(findRepoOnlyMarkers({ text: rewritten }), []);
    assert.ok(rewritten.includes(`\`${RUNNER} <command words>`), rewritten);
    assert.ok(rewritten.includes(`Start from the repo root: \`${RUNNER} daemon start\`.`), rewritten);
    assert.ok(rewritten.endsWith("- Reply is a JSON envelope."), rewritten);
  });

  it("points checkout paths at the installed skill folder", () => {
    const text =
      "Read `apps/runner/src/repro/README.md` and the skeleton `apps/runner/src/repro/template.mjs` first. Match `ScenarioPlanSchema` in `packages/contracts/src/run.ts`.";
    assert.equal(
      rewriteSkillText({ text, version: VERSION }),
      "Read `.claude/skills/sentra/repro/README.md` and the skeleton `.claude/skills/sentra/repro/template.mjs.txt` first. Match `ScenarioPlanSchema` in `.claude/skills/sentra/reference/run.ts.txt`.",
    );
  });

  it("rewrites the repro README's short contracts reference", () => {
    assert.equal(
      rewriteSkillText({ text: "shape (packages/contracts `run.ts`): result", version: VERSION }),
      "shape (`.claude/skills/sentra/reference/run.ts.txt`): result",
    );
  });

  it("leaves no checkout-only reference in the real skill and repro contract (the contracts schema is reference text)", () => {
    for (const file of realSkillFiles()) {
      const rewritten = rewriteSkillText({ text: file.text, version: VERSION });
      assert.deepEqual(findRepoOnlyMarkers({ text: rewritten }), [], file.name);
    }
  });

  it("keeps the real SKILL.md's daemon start and run recover preflight", () => {
    const skill = realSkillFiles().find((file) => file.name === "SKILL.md");
    assert.ok(skill !== undefined);
    const rewritten = rewriteSkillText({ text: skill.text, version: VERSION });
    assert.ok(rewritten.includes(`\`${RUNNER} daemon start\``));
    assert.ok(rewritten.includes(`\`${RUNNER} run recover --repoPath <repo>\``));
    assert.ok(rewritten.includes(`\`${RUNNER} table --runId <id> --phase <phase>\``));
  });
});
