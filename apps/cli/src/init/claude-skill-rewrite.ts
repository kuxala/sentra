/**
 * Turns the `/sentra` skill as written in the Sentra repo (`.ai/skills/sentra`) into the copy
 * `sentra init claude` writes into a user's repository. The source is a checkout-only skill: it finds
 * the runner through `SENTRA_HOME` and `npx tsx .../apps/runner/src/cli.ts`, which it calls
 * `sentra-runner`. The copy calls the runner through this package instead, pinned to its version.
 *
 * Pure text in, text out; applied at init time so the pinned version is the running CLI's.
 */

/** The installed skill folder, relative to the user's repository root. */
export const INSTALLED_SKILL_DIR = ".claude/skills/sentra";

const CONTRACTS_INSTALLED_PATH = "reference/run.ts.txt";

/**
 * Checkout paths the skill names, and where `sentra init claude` writes each file inside the
 * installed skill folder. Non-Markdown files get a `.txt` suffix so the user's TypeScript, ESLint or
 * bundler never picks them up as source; they are reference text for the agents.
 */
export const REFERENCE_FILES: readonly ReferenceFile[] = [
  { sourcePath: "apps/runner/src/repro/README.md", installedPath: "repro/README.md" },
  { sourcePath: "apps/runner/src/repro/template.mjs", installedPath: "repro/template.mjs.txt" },
  { sourcePath: "apps/runner/src/repro/context.ts", installedPath: "repro/context.ts.txt" },
  { sourcePath: "packages/contracts/src/run.ts", installedPath: CONTRACTS_INSTALLED_PATH },
];

/** The repro README's own short form of the contracts path. */
const CONTRACTS_SHORT_REFERENCE = "packages/contracts `run.ts`";
const RUNNER_ALIAS = /sentra-runner/g;
/** The SKILL.md bullet that says how to find and call the runner in a checkout. */
const LOCATE_RUNNER_LINE = /^- Locate it via `SENTRA_HOME`.*$/m;

/** Text that only resolves inside a Sentra checkout; none of it may survive the rewrite. */
export const REPO_ONLY_MARKERS: readonly string[] = [
  "SENTRA_HOME",
  "npx tsx",
  "apps/runner/",
  "packages/contracts/src",
  "sentra-runner",
];

export interface ReferenceFile {
  /** Path in the Sentra repo, as the skill text names it. */
  sourcePath: string;
  /** Path inside the installed skill folder. */
  installedPath: string;
}

export interface RunnerInvocationParams {
  version: string;
}

export interface FindRepoOnlyMarkersParams {
  text: string;
}

export interface RewriteSkillTextParams {
  text: string;
  version: string;
}

/** `npx sentra-qa@<version> runner`: the command every runner call in the installed skill starts with. */
export function runnerInvocation({ version }: RunnerInvocationParams): string {
  return `npx sentra-qa@${version} runner`;
}

function locateRunnerLine({ version }: RunnerInvocationParams): string {
  const runner = runnerInvocation({ version });
  return [
    `- Run from the repo under test: \`${runner} <command words> [--key value ...] [--json '<object>'|@file|-]\``,
    "(the `sentra-qa` npm package, Node 22+; no Sentra checkout needed).",
    `Start from the repo root: \`${runner} daemon start\`.`,
    "Daemon port: `SENTRA_RUNNER_PORT`, else `PORT`, else 5182.",
  ].join(" ");
}

function installedReference({ installedPath }: ReferenceFile): string {
  return `${INSTALLED_SKILL_DIR}/${installedPath}`;
}

/** Rewrites one skill file (SKILL.md, an agent prompt or a repro contract file). */
export function rewriteSkillText({ text, version }: RewriteSkillTextParams): string {
  const withPaths = REFERENCE_FILES.reduce(
    (current, file) => current.replaceAll(file.sourcePath, installedReference(file)),
    text.replace(LOCATE_RUNNER_LINE, locateRunnerLine({ version })),
  );
  return withPaths
    .replaceAll(CONTRACTS_SHORT_REFERENCE, `\`${INSTALLED_SKILL_DIR}/${CONTRACTS_INSTALLED_PATH}\``)
    .replace(RUNNER_ALIAS, runnerInvocation({ version }));
}

/** The repo-only markers still present in `text`; empty when the copy works outside a checkout. */
export function findRepoOnlyMarkers({ text }: FindRepoOnlyMarkersParams): string[] {
  return REPO_ONLY_MARKERS.filter((marker) => text.includes(marker));
}
