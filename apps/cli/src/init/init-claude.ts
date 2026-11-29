import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PACKAGE_VERSION } from "../version";
import { INSTALLED_SKILL_DIR, REFERENCE_FILES, rewriteSkillText, runnerInvocation } from "./claude-skill-rewrite";

/**
 * `sentra init claude`: write the `/sentra` Claude Code skill into `.claude/skills/sentra/` of the
 * user's repository, so it runs without a Sentra checkout. The source is `.ai/skills/sentra` plus
 * the checkout files it names (`REFERENCE_FILES`), copied raw into `dist/assets` by
 * `scripts/bundle.mjs`. Every file is rewritten at init time by `rewriteSkillText`, so runner calls
 * are `npx sentra-qa@<this version> runner ...` and paths point inside the installed folder.
 * Writes nothing else, never runs git.
 */

const SKILL_FILE = "SKILL.md";
const AGENTS_FOLDER = "agents";

export interface SkillSources {
  /** Folder with `SKILL.md` and `agents/*.md`. */
  skillDir: string;
  /** Folder that holds each `REFERENCE_FILES` entry at its repo path: the checkout, or `dist/assets/skill-files`. */
  filesRoot: string;
}

export interface ResolveSkillSourcesParams {
  assetsDir: string;
}

export interface InitClaudeParams {
  repoPath: string;
  force: boolean;
  sources: SkillSources;
  version?: string;
}

export type InitClaudeResult =
  | { kind: "written"; path: string; files: string[] }
  | { kind: "exists"; path: string }
  | { kind: "failed"; reason: string };

/** One file of the installed skill: its path inside `.claude/skills/sentra` and its source. */
interface SkillFile {
  relativePath: string;
  sourcePath: string;
}

/** The bundle's copy under `assetsDir`; the checkout's `.ai/skills/sentra` and runner repro folder otherwise. */
export function resolveSkillSources({ assetsDir }: ResolveSkillSourcesParams): SkillSources {
  const bundledSkill = join(assetsDir, ".ai", "skills", "sentra");
  if (existsSync(join(bundledSkill, SKILL_FILE))) {
    return { skillDir: bundledSkill, filesRoot: join(assetsDir, "skill-files") };
  }
  const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
  return { skillDir: join(repoRoot, ".ai", "skills", "sentra"), filesRoot: repoRoot };
}

function listSkillFiles({ skillDir, filesRoot }: SkillSources): SkillFile[] {
  const agents = readdirSync(join(skillDir, AGENTS_FOLDER))
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => ({ relativePath: join(AGENTS_FOLDER, name), sourcePath: join(skillDir, AGENTS_FOLDER, name) }));
  const references = REFERENCE_FILES.map((file) => ({
    relativePath: file.installedPath,
    sourcePath: join(filesRoot, file.sourcePath),
  }));
  return [{ relativePath: SKILL_FILE, sourcePath: join(skillDir, SKILL_FILE) }, ...agents, ...references];
}

interface NextStepsParams {
  version: string;
  agentCount: number;
}

function nextSteps({ version, agentCount }: NextStepsParams): string[] {
  return [
    `Wrote ${INSTALLED_SKILL_DIR} (SKILL.md, ${agentCount} agent prompts, the repro and plan contracts).`,
    `The skill calls the runner as \`${runnerInvocation({ version })} ...\`; no Sentra checkout is needed.`,
    "Next: open Claude Code in this repo and type /sentra",
    "Optional: list the app URL and start command (with {port}) in .ai/PROJECT.md so /sentra does not ask for them.",
  ];
}

/** Write `.claude/skills/sentra/` into the user's repository; an existing folder is kept unless `force`. */
export function runInitClaude({ repoPath, force, sources, version = PACKAGE_VERSION }: InitClaudeParams): InitClaudeResult {
  if (!existsSync(join(repoPath, ".git"))) {
    return { kind: "failed", reason: "run this in the root of a git repository" };
  }
  const skillPath = join(repoPath, ".claude", "skills", "sentra");
  if (existsSync(skillPath) && !force) {
    console.log(`${INSTALLED_SKILL_DIR} already exists; left it unchanged (pass --force to replace it).`);
    return { kind: "exists", path: skillPath };
  }

  const files = listSkillFiles(sources);
  const missing = files.filter((file) => !existsSync(file.sourcePath));
  if (missing.length > 0) {
    return { kind: "failed", reason: `skill files missing from this package: ${missing.map((file) => file.sourcePath).join(", ")}` };
  }

  rmSync(skillPath, { recursive: true, force: true });
  for (const file of files) {
    const target = join(skillPath, file.relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, rewriteSkillText({ text: readFileSync(file.sourcePath, "utf8"), version }), "utf8");
  }

  const agentCount = files.filter((file) => file.relativePath.startsWith(AGENTS_FOLDER)).length;
  for (const line of nextSteps({ version, agentCount })) console.log(line);
  return { kind: "written", path: skillPath, files: files.map((file) => file.relativePath) };
}
