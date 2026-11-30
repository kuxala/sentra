import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { connect, createServer } from "node:net";
import { ownedGroupId } from "./platform";
import { readProcessIdentity } from "./process-identity";
import type { ProcessIdentity } from "./process-identity";

export const START_OUTPUT_TAIL_LINES = 20;
const POLL_INTERVAL_MS = 500;
const PROBE_TIMEOUT_MS = 2_000;
const MAX_PARTIAL_LINE_CHARS = 8_192;

export type ProbeResult = { answered: true; status: number } | { answered: false; reason: string };

/**
 * One HTTP GET. "The app answers" means any HTTP response below 500; a connection error, a timeout or a
 * 5xx (a dev server still booting behind a proxy) means not yet.
 */
export async function probeApp({ url, timeoutMs = PROBE_TIMEOUT_MS }: { url: string; timeoutMs?: number }): Promise<ProbeResult> {
  try {
    const response = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
    return response.status < 500 ? { answered: true, status: response.status } : { answered: false, reason: `HTTP ${response.status}` };
  } catch (error) {
    return { answered: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export interface ProbeExtraOriginsParams {
  origins: readonly string[];
  timeoutMs?: number;
}

export interface DownOrigin {
  origin: string;
  reason: string;
}

/** One GET per origin in parallel. Any HTTP response (any status) is up; connection refused or timeout is down. */
export async function probeExtraOrigins({ origins, timeoutMs = PROBE_TIMEOUT_MS }: ProbeExtraOriginsParams): Promise<DownOrigin[]> {
  const results = await Promise.all(
    origins.map(async (origin): Promise<DownOrigin | null> => {
      try {
        const response = await fetch(origin, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
        await response.body?.cancel();
        return null;
      } catch (error) {
        const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
        return { origin, reason: `${error instanceof Error ? error.message : String(error)}${cause}` };
      }
    }),
  );
  return results.filter((result): result is DownOrigin => result !== null);
}

/** Last N lines of a stream pair, bounded in memory. */
export class OutputTail {
  private readonly lines: string[] = [];
  private partial = "";

  constructor(private readonly maxLines: number = START_OUTPUT_TAIL_LINES) {}

  push({ chunk }: { chunk: string }): void {
    const pieces = (this.partial + chunk).split(/\r?\n/);
    this.partial = (pieces.pop() ?? "").slice(-MAX_PARTIAL_LINE_CHARS);
    for (const line of pieces) {
      this.lines.push(line);
    }
    if (this.lines.length > this.maxLines) {
      this.lines.splice(0, this.lines.length - this.maxLines);
    }
  }

  /** Includes an unterminated final line. */
  text(): string {
    const all = this.partial === "" ? this.lines : [...this.lines, this.partial];
    return all.slice(-this.maxLines).join("\n");
  }
}

export function substitutePort({ command, port }: { command: string; port: number }): string {
  return command.split("{port}").join(String(port));
}

export async function findFreePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error("no free port"))));
    });
  });
}

function withoutPort({ env }: { env: NodeJS.ProcessEnv }): NodeJS.ProcessEnv {
  const copy = { ...env };
  delete copy.PORT;
  return copy;
}

/** A start command the runner launched. The runner owns it and may stop it. */
export interface StartedProcess {
  child: ChildProcess;
  identity: ProcessIdentity;
  tail: OutputTail;
  command: string;
  /** Resolves once the process exited. */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  exitState(): { code: number | null; signal: NodeJS.Signals | null } | null;
}

export interface StartProcessParams {
  /** Already contains the final port. */
  command: string;
  cwd: string;
  port: number;
  /** False for a fixed-port stack: PORT is not exported, so no service in it picks up the app port. */
  exportPort?: boolean;
}

export type StartProcessResult = { started: true; process: StartedProcess } | { started: false; reason: string };

/**
 * Runs a start command in its own process group (so it can be stopped as a unit) with PORT in the
 * environment. The caller journals the returned identity before relying on the process.
 */
export function startCommandProcess({ command, cwd, port, exportPort = true }: StartProcessParams): StartProcessResult {
  const child = spawn(command, {
    cwd,
    shell: true,
    // Windows: detached keeps the shell out of libuv's kill-on-close job, so like POSIX the tree outlives a crashed
    // daemon and `run recover` stops it as a tree (`taskkill /T /F`) from the journaled root. See platform.ts.
    detached: true,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: exportPort ? { ...process.env, PORT: String(port) } : withoutPort({ env: process.env }),
  });
  const pid = child.pid;
  if (pid === undefined) {
    return { started: false, reason: "the start command could not be spawned" };
  }
  const read = readProcessIdentity({ pid });
  const identity = read === null ? { pid, startedAt: new Date().toISOString(), processGroupId: pid } : { ...read, processGroupId: ownedGroupId({ pid, processGroupId: read.processGroupId }) };
  const tail = new OutputTail();
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => tail.push({ chunk }));
  child.stderr?.on("data", (chunk: string) => tail.push({ chunk }));
  let exitState: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", (code, signal) => {
      exitState = { code, signal };
      resolve(exitState);
    });
    child.once("error", (error) => {
      tail.push({ chunk: `${error.message}\n` });
      exitState = { code: null, signal: null };
      resolve(exitState);
    });
  });
  return { started: true, process: { child, identity, tail, command, exited, exitState: () => exitState } };
}

export type WaitForAppResult =
  | { answered: true; status: number }
  | { answered: false; reason: "timeout" | "process-exited" | "cancelled"; detail: string };

export interface WaitForAppParams {
  url: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** When provided, a non-zero exit of the start command fails the wait immediately. */
  started?: StartedProcess;
  intervalMs?: number;
}

/** Polls the URL until it answers, the budget ends, the run is cancelled or the start command fails. */
export async function waitForApp({ url, timeoutMs, signal, started, intervalMs = POLL_INTERVAL_MS }: WaitForAppParams): Promise<WaitForAppResult> {
  const deadline = Date.now() + timeoutMs;
  let lastReason = "no response";
  while (true) {
    if (signal?.aborted === true) {
      return { answered: false, reason: "cancelled", detail: "run cancelled while waiting for the app" };
    }
    const probe = await probeApp({ url, timeoutMs: Math.min(PROBE_TIMEOUT_MS, Math.max(250, deadline - Date.now())) });
    if (probe.answered) {
      return probe;
    }
    lastReason = probe.reason;
    const exit = started?.exitState() ?? null;
    if (exit !== null && exit.code !== 0) {
      return {
        answered: false,
        reason: "process-exited",
        detail: `start command exited with ${exit.signal !== null ? `signal ${exit.signal}` : `code ${exit.code ?? "unknown"}`}`,
      };
    }
    if (Date.now() + intervalMs >= deadline) {
      return { answered: false, reason: "timeout", detail: `no answer within ${Math.round(timeoutMs / 1000)} s (${lastReason})` };
    }
    await new Promise((done) => setTimeout(done, intervalMs));
  }
}

export interface PortListenParams {
  port: number;
  timeoutMs?: number;
}

/** True when something accepts a TCP connection on the port (IPv4 loopback, then IPv6 loopback). */
export async function portListens({ port, timeoutMs = PROBE_TIMEOUT_MS }: PortListenParams): Promise<boolean> {
  for (const host of ["127.0.0.1", "::1"]) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = connect({ host, port });
      const done = (result: boolean): void => {
        socket.destroy();
        resolve(result);
      };
      socket.setTimeout(timeoutMs, () => done(false));
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
    });
    if (open) {
      return true;
    }
  }
  return false;
}

export interface DownPortsParams {
  ports: readonly number[];
}

/** Ports from the list that nothing listens on, checked in parallel. */
export async function downPorts({ ports }: DownPortsParams): Promise<number[]> {
  const results = await Promise.all(ports.map(async (port) => ((await portListens({ port })) ? null : port)));
  return results.filter((port): port is number => port !== null);
}

export interface WaitForPortsParams {
  ports: readonly number[];
  timeoutMs: number;
  signal?: AbortSignal;
  started?: StartedProcess;
  intervalMs?: number;
}

/** Polls until every port listens, the budget ends, the run is cancelled or the start command fails. */
export async function waitForPorts({ ports, timeoutMs, signal, started, intervalMs = POLL_INTERVAL_MS }: WaitForPortsParams): Promise<WaitForAppResult> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    if (signal?.aborted === true) {
      return { answered: false, reason: "cancelled", detail: "run cancelled while waiting for the ready ports" };
    }
    const down = await downPorts({ ports });
    if (down.length === 0) {
      return { answered: true, status: 0 };
    }
    const exit = started?.exitState() ?? null;
    if (exit !== null && exit.code !== 0) {
      return { answered: false, reason: "process-exited", detail: `start command exited with ${exit.signal !== null ? `signal ${exit.signal}` : `code ${exit.code ?? "unknown"}`}` };
    }
    if (Date.now() + intervalMs >= deadline) {
      return { answered: false, reason: "timeout", detail: `ports not listening within ${Math.round(timeoutMs / 1000)} s: ${down.join(", ")}` };
    }
    await new Promise((done) => setTimeout(done, intervalMs));
  }
}

export interface PreStartCheckParams {
  command: string;
  cwd: string;
  timeoutMs: number;
}

export type PreStartCheckResult = { passed: true } | { passed: false; detail: string };

/** Runs the repo's pre-start check through the shell; anything but exit 0 within the budget fails it. */
export async function runPreStartCheck({ command, cwd, timeoutMs }: PreStartCheckParams): Promise<PreStartCheckResult> {
  return new Promise<PreStartCheckResult>((resolve) => {
    const child = spawn(command, { cwd, shell: true, stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs });
    const tail = new OutputTail();
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => tail.push({ chunk }));
    child.stderr?.on("data", (chunk: string) => tail.push({ chunk }));
    child.once("error", (error) => resolve({ passed: false, detail: error.message }));
    child.once("close", (code, signal) => {
      resolve(code === 0 ? { passed: true } : { passed: false, detail: `exited with ${signal !== null ? `signal ${signal}` : `code ${code ?? "unknown"}`}\n${tail.text()}` });
    });
  });
}

const WARM_TIMEOUT_MS = 60_000;

export interface WarmRoutesParams {
  urls: string[];
  timeoutMs?: number;
}

/** One GET per URL, in parallel, so a dev server compiles them before the first test; failures are ignored. */
export async function warmRoutes({ urls, timeoutMs = WARM_TIMEOUT_MS }: WarmRoutesParams): Promise<void> {
  await Promise.all(
    [...new Set(urls)].map(async (url) => {
      try {
        const response = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
        await response.arrayBuffer();
      } catch {
        // Warming is best effort; the tests report a real failure.
      }
    }),
  );
}
