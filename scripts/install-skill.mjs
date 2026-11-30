#!/usr/bin/env node
// Installs the sentra skill from .ai/skills/sentra (the source) for Claude Code and Codex, plus writing-qa-walkthroughs
// (read by sentra's walkthrough author) from .ai/skills/writing-qa-walkthroughs. Node built-ins only.
//   copies, per skill <name>: <repo>/.claude/skills/<name>, ~/.claude/skills/<name>, ~/.agents/skills/<name>
//   copies: .ai/skills/sentra/adapters/codex-agents/*.toml -> ~/.codex/agents/
// A target that differs from the source is left alone unless --force; with --force it is first backed up to
// ~/.sentra-install-backups/<timestamp>/. Never touches ~/.codex/config.toml. Usage: node scripts/install-skill.mjs [--force]
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_NAMES = ["sentra", "writing-qa-walkthroughs"];
const AGENTS_SOURCE = join(ROOT, ".ai", "skills", "sentra", "adapters", "codex-agents");
const HOME = homedir();
const FORCE = process.argv.includes("--force");
const BACKUP_ROOT = join(HOME, ".sentra-install-backups", new Date().toISOString().replace(/[:.]/g, "-"));

const SKILL_ROOTS = [join(ROOT, ".claude", "skills"), join(HOME, ".claude", "skills"), join(HOME, ".agents", "skills")];
const SKILL_INSTALLS = SKILL_NAMES.flatMap((name) =>
  SKILL_ROOTS.map((skillRoot) => ({ source: join(ROOT, ".ai", "skills", name), target: join(skillRoot, name) })),
);
const AGENTS_TARGET = join(HOME, ".codex", "agents");

/** Relative file paths under a directory, sorted. */
function filesOf(dir) {
  return readdirSync(dir, { recursive: true })
    .map((entry) => String(entry))
    .filter((entry) => statSync(join(dir, entry)).isFile())
    .sort();
}

function sameFile(left, right) {
  return existsSync(right) && statSync(right).isFile() && readFileSync(left).equals(readFileSync(right));
}

function sameTree(source, target) {
  if (!existsSync(target)) return false;
  const sourceFiles = filesOf(source);
  const targetFiles = filesOf(target);
  return sourceFiles.length === targetFiles.length
    && sourceFiles.every((file, index) => file === targetFiles[index] && sameFile(join(source, file), join(target, file)));
}

function backup(target) {
  const destination = join(BACKUP_ROOT, relative(HOME, target).startsWith("..") ? relative("/", target) : relative(HOME, target));
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(target, destination, { recursive: true });
  return destination;
}

let refused = 0;
function report(status, target, note = "") {
  console.log(`${status.padEnd(9)} ${target}${note === "" ? "" : `  (${note})`}`);
}

for (const { source, target } of SKILL_INSTALLS) {
  if (sameTree(source, target)) {
    report("current", target);
    continue;
  }
  if (existsSync(target)) {
    if (!FORCE) {
      report("differs", target, "left alone; rerun with --force to replace it");
      refused += 1;
      continue;
    }
    const saved = backup(target);
    rmSync(target, { recursive: true, force: true });
    cpSync(source, target, { recursive: true });
    report("replaced", target, `backup ${saved}`);
    continue;
  }
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true });
  report("installed", target);
}

mkdirSync(AGENTS_TARGET, { recursive: true });
for (const file of filesOf(AGENTS_SOURCE).filter((name) => name.endsWith(".toml"))) {
  const source = join(AGENTS_SOURCE, file);
  const target = join(AGENTS_TARGET, basename(file));
  if (sameFile(source, target)) {
    report("current", target);
    continue;
  }
  if (existsSync(target)) {
    if (!FORCE) {
      report("differs", target, "left alone; rerun with --force to replace it");
      refused += 1;
      continue;
    }
    const saved = backup(target);
    cpSync(source, target);
    report("replaced", target, `backup ${saved}`);
    continue;
  }
  cpSync(source, target);
  report("installed", target);
}

console.log("Codex needs per-run flags, not config edits: -s workspace-write -c sandbox_workspace_write.network_access=true --add-dir <repo>/.git (see adapters/codex.md).");
process.exit(refused > 0 ? 1 : 0);
