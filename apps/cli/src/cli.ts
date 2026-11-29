#!/usr/bin/env node
import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCi } from "./commands/ci-run";
import { runComment, runGate } from "./commands/comment-run";
import { findRepoRoot, readCliConfig, runLocal } from "./commands/local-run";
import type { LocalRunArgs } from "./commands/local-run";
import { runInitGithub } from "./init/init-github";
import { PACKAGE_VERSION } from "./version";

/**
 * The one `sentra` binary: local run, `ci`, `gate`, `init github`, `--version` and `--help`.
 *
 * The bundle (`scripts/bundle.mjs`) carries the dashboard, the qa-run-report skill and the runner's
 * repro helpers in `dist/`; `dist/assets` is `SENTRA_HOME`, so the report command finds the skill.
 * Run from a checkout, the dashboard comes from `apps/main-fe/dist` through the dev mapping below.
 */

/** Dev-only: `assetsDir` is a folder whose `dashboard` entry points at the built dashboard. */
const DEV_ASSETS_FOLDER = "sentra-dev-assets";
const DASHBOARD_FOLDER = "dashboard";
const DEV_DASHBOARD = join("apps", "main-fe", "dist");

/** Open item 5: no hosted cloud yet, so there is no built-in address. `config.cloudUrl` wins over `SENTRA_CLOUD_URL`. */
const ENV_CLOUD_URL: string | null = process.env["SENTRA_CLOUD_URL"] || null;
const NO_CLOUD_URL_MESSAGE =
  "No Sentra Cloud address: set \"cloudUrl\" in sentra.config.json or the SENTRA_CLOUD_URL environment variable.";

const USAGE = `usage: sentra [command] [options]

Commands:
  (no command)   Test the app in this repository as the configured customer types.
  ci             Run in GitHub Actions: pull_request, or issue_comment for @sentra commands.
  gate           Check an @sentra comment before checkout (issue_comment events).
  init github    Write .github/workflows/sentra.yml; pass --force to replace it.
  --version      Print the version.
  --help         Print this help.

Options of the local run:
  --url <url>    Use an app that is already running; start nothing.
  --once         Run once and exit; do not keep the dashboard open.
  --headed       Show the browser windows while the tests run.
  --no-open      Do not open the dashboard in the default browser.
  --recalibrate  Measure browser capacity again.`;

const LOCAL_VALUE_FLAGS: readonly string[] = ["url"];
const LOCAL_BOOLEAN_FLAGS: readonly string[] = ["once", "headed", "no-open", "recalibrate"];

type Command =
  | { kind: "local"; args: LocalRunArgs }
  | { kind: "ci" }
  | { kind: "gate" }
  | { kind: "init-github"; force: boolean }
  | { kind: "version" }
  | { kind: "help" };

type ParseResult = { kind: "ok"; command: Command } | { kind: "error"; message: string };

type ParseLocalResult = { kind: "ok"; args: LocalRunArgs } | { kind: "error"; message: string };

interface ParseLocalParams {
  argv: readonly string[];
}

interface ParseInitParams {
  argv: readonly string[];
}

interface RunCommandParams {
  command: Command;
  cwd: string;
  assetsDir: string;
}

interface DevAssetsDirParams {
  repoRoot: string;
}

// ---------------------------------------------------------------------------
// Assets: `dist/assets` when bundled, the checkout's dashboard for development
// ---------------------------------------------------------------------------

function toRealPath({ path }: { path: string }): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * The local run joins `dashboard` onto `assetsDir`, while a checkout's dashboard is built straight
 * into `apps/main-fe/dist`. A temp folder with that one entry maps the two, without writing in the
 * user's repository.
 */
function devAssetsDir({ repoRoot }: DevAssetsDirParams): string {
  const assetsDir = join(tmpdir(), DEV_ASSETS_FOLDER);
  const dashboardDir = join(repoRoot, DEV_DASHBOARD);
  if (!existsSync(join(dashboardDir, "index.html"))) {
    return assetsDir;
  }
  try {
    mkdirSync(assetsDir, { recursive: true });
    const link = join(assetsDir, DASHBOARD_FOLDER);
    const target = toRealPath({ path: dashboardDir });
    const current = toRealPath({ path: link });
    if (target === null || current !== target) {
      rmSync(link, { recursive: true, force: true });
      // A junction needs no elevation on Windows; the type argument is ignored elsewhere.
      symlinkSync(dashboardDir, link, process.platform === "win32" ? "junction" : "dir");
    }
    return assetsDir;
  } catch {
    // No mapping: the local run keeps its results in the terminal and the report.
    return assetsDir;
  }
}

/** The bundle's asset folder when it exists; the repo checkout otherwise. */
function resolveAssetsDir(): string {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const bundled = join(moduleDir, "assets");
  if (existsSync(bundled)) {
    process.env["SENTRA_HOME"] = bundled;
    return bundled;
  }
  const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
  return devAssetsDir({ repoRoot });
}

// ---------------------------------------------------------------------------
// argv
// ---------------------------------------------------------------------------

function parseLocalArgs({ argv }: ParseLocalParams): ParseLocalResult {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index] ?? "";
    if (!word.startsWith("--")) {
      return { kind: "error", message: `unknown argument: ${word}` };
    }
    const [name = "", inlineValue] = word.slice(2).split("=", 2) as [string, string | undefined];
    if (LOCAL_BOOLEAN_FLAGS.includes(name) && inlineValue === undefined) {
      flags.set(name, "true");
      continue;
    }
    if (!LOCAL_VALUE_FLAGS.includes(name)) {
      return { kind: "error", message: `unknown option: --${name}` };
    }
    const value = inlineValue ?? argv[(index += 1)];
    if (value === undefined) {
      return { kind: "error", message: `--${name} needs a value` };
    }
    flags.set(name, value);
  }
  return {
    kind: "ok",
    args: {
      url: flags.get("url") ?? null,
      once: flags.has("once"),
      headed: flags.has("headed"),
      open: !flags.has("no-open"),
      recalibrate: flags.has("recalibrate"),
    },
  };
}

function parseInitArgs({ argv }: ParseInitParams): ParseResult {
  if (argv[0] !== "github") {
    return { kind: "error", message: "init needs the `github` target" };
  }
  const rest = argv.slice(1);
  const unknown = rest.filter((word) => word !== "--force");
  if (unknown.length > 0) {
    return { kind: "error", message: `unknown option for init github: ${unknown.join(", ")}` };
  }
  return { kind: "ok", command: { kind: "init-github", force: rest.length > 0 } };
}

/** No dependency, the same `--name value` and `--name=value` forms as the runner's test command. */
function parseInvocation({ argv }: { argv: readonly string[] }): ParseResult {
  const [first = ""] = argv;
  if (first === "") {
    return {
      kind: "ok",
      command: { kind: "local", args: { url: null, once: false, headed: false, open: true, recalibrate: false } },
    };
  }
  if (first === "--version") {
    return argv.length === 1
      ? { kind: "ok", command: { kind: "version" } }
      : { kind: "error", message: "--version takes no arguments" };
  }
  if (first === "--help") {
    return argv.length === 1
      ? { kind: "ok", command: { kind: "help" } }
      : { kind: "error", message: "--help takes no arguments" };
  }
  if (first.startsWith("--")) {
    const parsed = parseLocalArgs({ argv });
    return parsed.kind === "ok" ? { kind: "ok", command: { kind: "local", args: parsed.args } } : parsed;
  }
  if (first === "ci" || first === "gate") {
    if (argv.length > 1) {
      return { kind: "error", message: `${first} takes no arguments` };
    }
    return { kind: "ok", command: { kind: first } };
  }
  if (first === "init") {
    return parseInitArgs({ argv: argv.slice(1) });
  }
  return { kind: "error", message: `unknown command: ${first}` };
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** `config.cloudUrl`, then `SENTRA_CLOUD_URL`; null when neither is set. */
function cloudUrlFor({ cwd }: { cwd: string }): string | null {
  const repoRoot = findRepoRoot({ cwd });
  if (repoRoot === null) {
    return ENV_CLOUD_URL;
  }
  const config = readCliConfig({ repoPath: repoRoot });
  return config.kind === "ok" ? (config.config.cloudUrl ?? ENV_CLOUD_URL) : ENV_CLOUD_URL;
}

/** `ci` is the workflow entry point for both events: a pull request push and an @sentra comment. */
async function runCiCommand({ cwd, assetsDir }: { cwd: string; assetsDir: string }): Promise<number> {
  const eventName = process.env["GITHUB_EVENT_NAME"] ?? "";
  const cloudUrl = cloudUrlFor({ cwd });
  if (cloudUrl === null && (eventName === "pull_request" || eventName === "issue_comment")) {
    console.error(NO_CLOUD_URL_MESSAGE);
    return 2;
  }
  if (cloudUrl !== null && eventName === "pull_request") {
    return runCi({ cwd, cloudUrl, assetsDir });
  }
  if (cloudUrl !== null && eventName === "issue_comment") {
    return runComment({ cwd, cloudUrl, assetsDir });
  }
  console.error("ci handles pull_request and issue_comment events");
  return 2;
}

async function runCommand({ command, cwd, assetsDir }: RunCommandParams): Promise<number> {
  switch (command.kind) {
    case "local":
      return runLocal({ cwd, args: command.args, assetsDir });
    case "ci":
      return runCiCommand({ cwd, assetsDir });
    case "gate":
      return runGate({ env: process.env });
    case "init-github": {
      const repoPath = findRepoRoot({ cwd }) ?? cwd;
      const result = runInitGithub({ repoPath, force: command.force });
      if (result.kind === "failed") {
        console.error(result.reason);
        return 2;
      }
      return 0;
    }
    case "version":
      console.log(PACKAGE_VERSION);
      return 0;
    case "help":
      console.log(USAGE);
      return 0;
  }
}

async function main(): Promise<number> {
  const parsed = parseInvocation({ argv: process.argv.slice(2) });
  if (parsed.kind === "error") {
    console.error(parsed.message);
    console.error(USAGE);
    return 2;
  }
  return runCommand({ command: parsed.command, cwd: process.cwd(), assetsDir: resolveAssetsDir() });
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`[unexpected] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  },
);
