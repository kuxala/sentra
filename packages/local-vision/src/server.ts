import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { accessSync, constants } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import type { LocalVisionPlatform } from "@sentra/contracts";

/**
 * Lifecycle of the pinned `llama-server` binary: one server per process, bound to loopback
 * only, stopped gracefully and then forcibly on every supported OS.
 *
 * Expected failures (missing binary, unsupported target, no free port, health never coming up,
 * early exit) are returned as `unavailable` with a one-line reason. Nothing in here throws.
 * Logging is one line per state change and never contains a prompt or an image.
 */

const HOST = "127.0.0.1";
const CONTEXT_SIZE = 4096;
const DEFAULT_HEALTH_TIMEOUT_MS = 120_000;
const DEFAULT_HEALTH_POLL_INTERVAL_MS = 250;
const DEFAULT_STOP_GRACE_MS = 5_000;
const FORCED_STOP_TIMEOUT_MS = 2_000;
const HEALTH_REQUEST_TIMEOUT_MS = 2_000;
const TASKKILL_TIMEOUT_MS = 15_000;
const EXIT_REASON_STDERR_CHARS = 300;

/** Decision 8: prebuilt binaries exist for these targets only; everything else is `unavailable`. */
const SUPPORTED_PLATFORMS: ReadonlySet<string> = new Set<LocalVisionPlatform>([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "win32-x64",
]);

/** The OS target the binary was built for; injectable so a caller can reason about another machine. */
export interface LocalVisionServerTarget {
  os: NodeJS.Platform;
  arch: string;
}

/** One line per state change. Receives states and ports, never prompt or screenshot content. */
export type LocalVisionServerLogger = (line: string) => void;

export interface LocalVisionServerOptions {
  /** Absolute path to the `llama-server` executable from the pinned, verified download. */
  binaryPath: string;
  modelPath: string;
  projectorPath: string;
  /** How long the server may take to report healthy. First load on CPU is slow. */
  healthTimeoutMs?: number;
  healthPollIntervalMs?: number;
  /** Grace period between SIGTERM and the forced kill. */
  stopGraceMs?: number;
  target?: LocalVisionServerTarget;
  log?: LocalVisionServerLogger;
}

export interface LocalVisionServer {
  /** Loopback only, for example `http://127.0.0.1:51234`. */
  url: string;
  port: number;
  process: ChildProcess;
  /** Graceful stop, then forced. Idempotent: a second call resolves without doing anything. */
  stop: () => Promise<void>;
}

export type LocalVisionServerResult = { kind: "ready"; server: LocalVisionServer } | { kind: "unavailable"; reason: string };

interface ResolvedServerOptions {
  binaryPath: string;
  modelPath: string;
  projectorPath: string;
  healthTimeoutMs: number;
  healthPollIntervalMs: number;
  stopGraceMs: number;
  target: LocalVisionServerTarget;
  log: LocalVisionServerLogger;
}

interface RunningServer {
  key: string;
  server: LocalVisionServer;
}

interface ServerHooks {
  detach: () => void;
}

/** The first reason the child stopped being usable, captured once for the startup path. */
interface ChildExitState {
  reason: string | null;
}

interface StopServerOptions {
  url: string;
  child: ChildProcess;
  options: ResolvedServerOptions;
  detachHooks: () => void;
}

let running: RunningServer | null = null;
let startQueue: Promise<unknown> = Promise.resolve();

/**
 * Starts the local vision server, or returns it when one is already running for the same
 * binary and weights. Starts are serialized so two concurrent callers cannot spawn two servers.
 */
export function startLocalVisionServer(options: LocalVisionServerOptions): Promise<LocalVisionServerResult> {
  const attempt = startQueue.then(
    () => startOnce(options),
    () => startOnce(options),
  );
  startQueue = attempt.then(
    () => undefined,
    () => undefined,
  );
  return attempt;
}

async function startOnce(options: LocalVisionServerOptions): Promise<LocalVisionServerResult> {
  const resolved = resolveOptions({ options });
  const key = serverKey({ options: resolved });

  if (running !== null) {
    if (running.key === key && !isExited({ child: running.server.process })) {
      resolved.log(`reusing the running vision server on ${running.server.url}`);
      return { kind: "ready", server: running.server };
    }
    // Different files, or the reused server died: one server per process, so the old one goes first.
    await running.server.stop();
  }

  const targetProblem = unsupportedTargetReason({ target: resolved.target });
  if (targetProblem !== null) {
    return unavailable({ log: resolved.log, reason: targetProblem });
  }

  const binaryProblem = missingBinaryReason({ target: resolved.target, binaryPath: resolved.binaryPath });
  if (binaryProblem !== null) {
    return unavailable({ log: resolved.log, reason: binaryProblem });
  }

  const port = await freePort();
  if (port === null) {
    return unavailable({ log: resolved.log, reason: `could not bind a free port on ${HOST}` });
  }

  resolved.log(`starting vision server on ${HOST}:${port}`);
  let child: ChildProcess;
  try {
    child = spawn(resolved.binaryPath, serverArgs({ options: resolved, port }), {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
      detached: resolved.target.os !== "win32",
    });
  } catch (error) {
    return unavailable({ log: resolved.log, reason: `vision server failed to start: ${errorMessage({ error })}` });
  }
  const exitState = trackChild({ child });
  const url = `http://${HOST}:${port}`;
  const healthProblem = await waitForHealth({
    url,
    child,
    exitState,
    timeoutMs: resolved.healthTimeoutMs,
    pollIntervalMs: resolved.healthPollIntervalMs,
  });
  if (healthProblem !== null) {
    await terminateChild({ child, target: resolved.target, graceMs: resolved.stopGraceMs });
    return unavailable({ log: resolved.log, reason: healthProblem });
  }

  let hooks: ServerHooks | null = null;
  const stop = createStop({
    url,
    child,
    options: resolved,
    detachHooks: () => {
      hooks?.detach();
    },
  });
  const server: LocalVisionServer = { url, port, process: child, stop };
  hooks = installServerHooks({ server, stop, target: resolved.target });
  running = { key, server };

  resolved.log(`vision server listening on ${url}`);
  return { kind: "ready", server };
}

function resolveOptions({ options }: { options: LocalVisionServerOptions }): ResolvedServerOptions {
  return {
    binaryPath: resolve(options.binaryPath),
    modelPath: resolve(options.modelPath),
    projectorPath: resolve(options.projectorPath),
    healthTimeoutMs: positiveMs({ value: options.healthTimeoutMs, fallback: DEFAULT_HEALTH_TIMEOUT_MS }),
    healthPollIntervalMs: positiveMs({ value: options.healthPollIntervalMs, fallback: DEFAULT_HEALTH_POLL_INTERVAL_MS }),
    stopGraceMs: positiveMs({ value: options.stopGraceMs, fallback: DEFAULT_STOP_GRACE_MS }),
    target: options.target ?? { os: process.platform, arch: process.arch },
    log: options.log ?? writeLogLine,
  };
}

function positiveMs({ value, fallback }: { value: number | undefined; fallback: number }): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function writeLogLine(line: string): void {
  process.stderr.write(`${line}\n`);
}

function errorMessage({ error }: { error: unknown }): string {
  return error instanceof Error ? error.message : String(error);
}

function serverKey({ options }: { options: ResolvedServerOptions }): string {
  return [options.binaryPath, options.modelPath, options.projectorPath].join("\u0000");
}

function unavailable({ log, reason }: { log: LocalVisionServerLogger; reason: string }): LocalVisionServerResult {
  log(`vision server unavailable: ${reason}`);
  return { kind: "unavailable", reason };
}

function unsupportedTargetReason({ target }: { target: LocalVisionServerTarget }): string | null {
  const platform = `${target.os}-${target.arch}`;
  if (SUPPORTED_PLATFORMS.has(platform)) {
    return null;
  }
  return `the vision model is not available on ${platform}`;
}

function missingBinaryReason({ target, binaryPath }: { target: LocalVisionServerTarget; binaryPath: string }): string | null {
  const mode = target.os === "win32" ? constants.F_OK : constants.X_OK;
  try {
    accessSync(binaryPath, mode);
    return null;
  } catch {
    return `vision server binary is missing at ${binaryPath}`;
  }
}

/** Asks the OS for a free port: bind port 0, read it, close. The port is released, so a bind can still lose a race. */
async function freePort(): Promise<number | null> {
  const probe = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(0, HOST, () => {
        resolve();
      });
    });
    const address = probe.address();
    if (address === null || typeof address === "string") {
      return null;
    }
    return address.port;
  } catch {
    return null;
  } finally {
    await new Promise<void>((resolve) => {
      probe.close(() => {
        resolve();
      });
    });
  }
}

function serverArgs({ options, port }: { options: ResolvedServerOptions; port: number }): string[] {
  return [
    "--host",
    HOST,
    "--port",
    String(port),
    "--model",
    options.modelPath,
    "--mmproj",
    options.projectorPath,
    "--ctx-size",
    String(CONTEXT_SIZE),
  ];
}

function trackChild({ child }: { child: ChildProcess }): ChildExitState {
  const state: ChildExitState = { reason: null };
  let stderrTail = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-EXIT_REASON_STDERR_CHARS);
  });
  child.once("error", (error: Error) => {
    state.reason ??= `vision server failed to start: ${error.message}`;
  });
  child.once("exit", (code, signal) => {
    state.reason ??= `vision server exited early (${describeExit({ code, signal, stderrTail })})`;
  });
  return state;
}

function describeExit({ code, signal, stderrTail }: { code: number | null; signal: NodeJS.Signals | null; stderrTail: string }): string {
  const how = signal !== null ? `signal ${signal}` : `code ${code ?? "unknown"}`;
  const tail = stderrTail.replace(/\s+/g, " ").trim();
  return tail === "" ? how : `${how}: ${tail}`;
}

/** Polls `/health` until it answers 2xx, the child exits, or the budget runs out. Null means healthy. */
async function waitForHealth({
  url,
  child,
  exitState,
  timeoutMs,
  pollIntervalMs,
}: {
  url: string;
  child: ChildProcess;
  exitState: ChildExitState;
  timeoutMs: number;
  pollIntervalMs: number;
}): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (exitState.reason !== null) {
      return exitState.reason;
    }
    if (isExited({ child })) {
      return "vision server exited before it became healthy";
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return `vision server did not become healthy within ${timeoutMs} ms`;
    }
    const healthy = await healthAttempt({ url, timeoutMs: Math.min(remaining, HEALTH_REQUEST_TIMEOUT_MS) });
    if (healthy) {
      // It answered 2xx. An exit that raced the response still wins, so report it if it happened.
      return exitState.reason;
    }
    await sleep({ ms: Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())) });
  }
}

async function healthAttempt({ url, timeoutMs }: { url: string; timeoutMs: number }): Promise<boolean> {
  try {
    const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

function sleep({ ms }: { ms: number }): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isExited({ child }: { child: ChildProcess }): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitForExit({ child, timeoutMs }: { child: ChildProcess; timeoutMs: number }): Promise<boolean> {
  if (isExited({ child })) {
    return true;
  }
  const exited = once(child, "exit").then(
    () => true,
    () => true,
  );
  const timedOut = sleep({ ms: timeoutMs }).then(() => false);
  return Promise.race([exited, timedOut]);
}

/** SIGTERM (or `taskkill`), wait, then SIGKILL (or `taskkill /F`). Never throws. */
async function terminateChild({ child, target, graceMs }: { child: ChildProcess; target: LocalVisionServerTarget; graceMs: number }): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || isExited({ child })) {
    return;
  }
  gracefulStop({ pid, target });
  if (await waitForExit({ child, timeoutMs: graceMs })) {
    return;
  }
  forceKillProcess({ pid, target });
  await waitForExit({ child, timeoutMs: FORCED_STOP_TIMEOUT_MS });
}

function gracefulStop({ pid, target }: { pid: number; target: LocalVisionServerTarget }): void {
  if (target.os === "win32") {
    taskkill({ pid, force: false });
    return;
  }
  signalProcess({ pid, signal: "SIGTERM", group: true });
}

function forceKillProcess({ pid, target }: { pid: number | undefined; target: LocalVisionServerTarget }): void {
  if (pid === undefined) {
    return;
  }
  if (target.os === "win32") {
    taskkill({ pid, force: true });
    return;
  }
  signalProcess({ pid, signal: "SIGKILL", group: true });
}

/** POSIX: the child leads its own process group (`detached`), so the group is signalled first. */
function signalProcess({ pid, signal, group }: { pid: number; signal: NodeJS.Signals; group: boolean }): void {
  if (group) {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // No such group (already reaped): fall through to the bare pid.
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone.
  }
}

/** Windows has no signals: `taskkill /T` asks nicely for console apps and `/F` is the forced kill. */
function taskkill({ pid, force }: { pid: number; force: boolean }): boolean {
  const args = ["/PID", String(pid), "/T"];
  if (force) {
    args.push("/F");
  }
  try {
    execFileSync("taskkill.exe", args, { windowsHide: true, timeout: TASKKILL_TIMEOUT_MS, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function createStop({ url, child, options, detachHooks }: StopServerOptions): () => Promise<void> {
  let stopping: Promise<void> | null = null;
  return () => {
    stopping ??= stopServer({ url, child, options, detachHooks });
    return stopping;
  };
}

async function stopServer({ url, child, options, detachHooks }: StopServerOptions): Promise<void> {
  if (running !== null && running.server.process === child) {
    running = null;
  }
  detachHooks();
  if (isExited({ child })) {
    return;
  }
  options.log(`stopping vision server on ${url}`);
  await terminateChild({ child, target: options.target, graceMs: options.stopGraceMs });
}

/**
 * A crashed CLI must not leak a server. `exit` force-kills synchronously; Ctrl-C first tries the
 * graceful stop, then lets the default signal disposition end the process, unless the host CLI has
 * its own listener for that signal (then the host owns the shutdown).
 */
function installServerHooks({
  server,
  stop,
  target,
}: {
  server: LocalVisionServer;
  stop: () => Promise<void>;
  target: LocalVisionServerTarget;
}): ServerHooks {
  const signals = shutdownSignals();
  let detached = false;

  function detach(): void {
    if (detached) {
      return;
    }
    detached = true;
    process.removeListener("exit", handleExit);
    for (const signal of signals) {
      process.removeListener(signal, handleSignal);
    }
  }

  function handleExit(): void {
    forceKillProcess({ pid: server.process.pid, target });
  }

  function handleSignal(signal: NodeJS.Signals): void {
    // Counted now, before the host's own listener runs (and possibly removes itself): when the host
    // handles the signal it owns the shutdown, so re-raising would cut its cleanup short.
    const hostHandlesSignal = process.listenerCount(signal) > 1;
    void stop().finally(() => {
      detach();
      if (!hostHandlesSignal && process.listenerCount(signal) === 0) {
        process.kill(process.pid, signal);
      }
    });
  }

  process.once("exit", handleExit);
  for (const signal of signals) {
    process.on(signal, handleSignal);
  }
  return { detach };
}

/** Windows adds Ctrl+Break; SIGTERM never arrives there but stays harmless. */
function shutdownSignals(): NodeJS.Signals[] {
  return process.platform === "win32" ? ["SIGINT", "SIGTERM", "SIGBREAK"] : ["SIGINT", "SIGTERM"];
}
