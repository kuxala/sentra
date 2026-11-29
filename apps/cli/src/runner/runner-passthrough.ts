import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `sentra runner <command words> ...` runs the runner's own CLI (`apps/runner/src/cli.ts`) with the
 * arguments unchanged: same commands, flags, JSON envelope and exit codes (0 ok, 1 `ok:false`, 2 usage).
 *
 * Bundled, that CLI is `dist/runner.mjs` next to `dist/cli.mjs` (see `scripts/bundle.mjs`), and its
 * `daemon start` spawns `dist/runner.mjs daemon start --foreground` as the detached daemon. From a
 * checkout it is the TypeScript source run through `tsx`. The child inherits stdio (so `--json -`
 * reads this process's stdin) and the environment, including `SENTRA_HOME` set by the caller.
 */

const BUNDLED_RUNNER_FILE = "runner.mjs";
const SOURCE_RUNNER = join("apps", "runner", "src", "cli.ts");

export type RunnerEntry =
  | { kind: "bundled"; path: string }
  | { kind: "source"; path: string };

export interface RunRunnerParams {
  args: readonly string[];
}

interface NodeArgumentsParams {
  entry: RunnerEntry;
  args: readonly string[];
}

/** `dist/runner.mjs` when this module is the bundle; the checkout's runner source otherwise. */
export function resolveRunnerEntry(): RunnerEntry {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const bundled = join(moduleDir, BUNDLED_RUNNER_FILE);
  if (existsSync(bundled)) {
    return { kind: "bundled", path: bundled };
  }
  const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
  return { kind: "source", path: join(repoRoot, SOURCE_RUNNER) };
}

/** The `node` arguments that run the runner CLI with `args`. */
export function runnerNodeArguments({ entry, args }: NodeArgumentsParams): string[] {
  if (entry.kind === "bundled") {
    return [entry.path, ...args];
  }
  return ["--import", import.meta.resolve("tsx"), entry.path, ...args];
}

/** Runs the runner CLI to completion and returns its exit code; 2 when it could not run or was killed. */
export function runRunner({ args }: RunRunnerParams): number {
  const entry = resolveRunnerEntry();
  if (!existsSync(entry.path)) {
    console.error(`runner not found at ${entry.path}`);
    return 2;
  }
  const result = spawnSync(process.execPath, runnerNodeArguments({ entry, args }), { stdio: "inherit" });
  if (result.error !== undefined) {
    console.error(`runner failed to start: ${result.error.message}`);
    return 2;
  }
  return result.status ?? 2;
}
