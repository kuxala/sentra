import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { promisify } from "node:util";
import { descendantsOf, readProcessTable } from "../run/process-identity";

const execFileAsync = promisify(execFile);

/** `lsof -Fp` output is `p<pid>` lines. Exit 1 with empty output means no match. */
async function lsofPids({ args }: { args: string[] }): Promise<{ ok: true; pids: number[]; raw: string } | { ok: false; reason: string }> {
  try {
    const { stdout } = await execFileAsync("lsof", args, { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
    return { ok: true, pids: [...stdout.matchAll(/^p(\d+)$/gm)].map((match) => Number(match[1])), raw: stdout };
  } catch (error) {
    const failed = error as { code?: number | string; stdout?: string };
    if (failed.code === 1) {
      return { ok: true, pids: [], raw: failed.stdout ?? "" };
    }
    return { ok: false, reason: `lsof unavailable or failed (${String(failed.code ?? "unknown")})` };
  }
}

/** PIDs listening (TCP, any local address) on `port`. */
export function listeningPids({ port }: { port: number }): Promise<{ ok: true; pids: number[] } | { ok: false; reason: string }> {
  return lsofPids({ args: ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"] }).then((result) => (result.ok ? { ok: true, pids: [...new Set(result.pids)] } : result));
}

/** Current working directory of a process (realpath), or null when unreadable. */
export async function processCwd({ pid }: { pid: number }): Promise<string | null> {
  const result = await lsofPids({ args: ["-a", "-p", String(pid), "-d", "cwd", "-Fn"] });
  if (!result.ok) {
    return null;
  }
  const line = result.raw.split("\n").find((entry) => entry.startsWith("n"));
  if (line === undefined) {
    return null;
  }
  try {
    return realpathSync(line.slice(1));
  } catch {
    return line.slice(1);
  }
}

/** The owned process plus every descendant PID, from one process-table snapshot. */
export async function ownedTreePids({ rootPid }: { rootPid: number }): Promise<number[]> {
  const rows = await readProcessTable();
  return [rootPid, ...descendantsOf({ rows, rootPid }).map((row) => row.pid)];
}
