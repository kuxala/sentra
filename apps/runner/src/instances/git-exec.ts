import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER = 128 * 1024 * 1024;

export interface GitRunParams {
  cwd: string;
  args: string[];
}

export interface GitRunSuccess {
  ok: true;
  stdout: string;
}

export interface GitRunFailure {
  ok: false;
  /** Process exit code, or null when git could not run. */
  exitCode: number | null;
  stdout: string;
  detail: string;
}

export type GitRunResult = GitRunSuccess | GitRunFailure;

interface ExecFailure {
  code?: number | string;
  stdout?: string;
  stderr?: string;
  message?: string;
}

/** Runs git without a shell. Callers decide which subcommands they run; this module never interprets them. */
export async function runGit({ cwd, args }: GitRunParams): Promise<GitRunResult> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: GIT_MAX_BUFFER });
    return { ok: true, stdout };
  } catch (error) {
    const failed = error as ExecFailure;
    return {
      ok: false,
      exitCode: typeof failed.code === "number" ? failed.code : null,
      stdout: failed.stdout ?? "",
      detail: (failed.stderr ?? failed.message ?? "git failed").trim().slice(0, 2_000),
    };
  }
}
