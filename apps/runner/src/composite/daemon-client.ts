import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { RunnerResponseSchema } from "@sentra/contracts";
import type { RunnerCommand, RunnerError, RunnerRequest, RunnerResponse } from "@sentra/contracts";
import { shutdownSignals } from "../run/platform";
import { runnerSourceVersion } from "../run/runner-source-version";
import type { HealthResponse } from "../server";

export const DEFAULT_DAEMON_PORT = 5182;
export const DAEMON_HOST = "127.0.0.1";
const START_TIMEOUT_MS = 15_000;

/** The reply of one command when it answered `ok: true`. */
export type OkResponse<Command extends RunnerCommand> = Extract<RunnerResponse, { command: Command; ok: true }>;

/** `SENTRA_RUNNER_PORT`, else `PORT`, else 5182. */
export function resolveDaemonPort(): number {
  return Number(process.env.SENTRA_RUNNER_PORT ?? process.env.PORT ?? DEFAULT_DAEMON_PORT);
}

export function isOkResponseFor<Command extends RunnerCommand>(response: RunnerResponse, command: Command): response is OkResponse<Command> {
  return response.command === command && response.ok;
}

export async function fetchHealth(port: number): Promise<HealthResponse | null> {
  try {
    const response = await fetch(`http://${DAEMON_HOST}:${port}/health`, { signal: AbortSignal.timeout(1500) });
    return response.ok ? ((await response.json()) as HealthResponse) : null;
  } catch {
    return null;
  }
}

export async function postCommand({ port, request }: { port: number; request: RunnerRequest }): Promise<RunnerResponse> {
  const response = await fetch(`http://${DAEMON_HOST}:${port}/command`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  const body: unknown = await response.json();
  const parsed = RunnerResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error(`runner answered ${response.status}: ${JSON.stringify(body)}`);
  }
  return parsed.data;
}

export type DaemonState = { status: "absent" } | { status: "current"; health: HealthResponse } | { status: "stale"; health: HealthResponse };

/** A daemon is stale when it started from runner or contracts source older than this CLI's (it keeps the code it loaded). */
export async function daemonStateOf({ port }: { port: number }): Promise<DaemonState> {
  const health = await fetchHealth(port);
  if (health === null) {
    return { status: "absent" };
  }
  return health.sourceVersion === runnerSourceVersion() ? { status: "current", health } : { status: "stale", health };
}

export type StopStaleOutcome = { ok: true } | { ok: false; error: RunnerError };

/** Stops a stale daemon that holds no run; one holding a run is left alone and named, since its run lives only in its memory. */
export async function stopStaleDaemon({ port, health }: { port: number; health: HealthResponse }): Promise<StopStaleOutcome> {
  const status = await postCommand({ port, request: { command: "daemon status" } });
  const activeRunId = status.ok && status.command === "daemon status" ? status.result.activeRunId : null;
  if (activeRunId !== null) {
    return {
      ok: false,
      error: {
        code: "daemon-stale",
        message: `runner daemon pid ${health.pid} runs code older than ${runnerSourceVersion()} in apps/runner/src or packages/contracts/src and holds run ${activeRunId}; its answers (validation, compile) follow the old code. End that run (sentra-runner run end --runId ${activeRunId}), run sentra-runner daemon stop, then start the run again`,
      },
    };
  }
  await postCommand({ port, request: { command: "daemon stop" } });
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if ((await fetchHealth(port)) === null) {
      return { ok: true };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return { ok: false, error: { code: "daemon-stale", message: `stale runner daemon pid ${health.pid} did not stop within ${START_TIMEOUT_MS} ms` } };
}

/** Starts the daemon unless a current one answers; a stale idle daemon is replaced first. */
export async function startDaemon({ port, foreground }: { port: number; foreground: boolean }): Promise<RunnerResponse> {
  const state = await daemonStateOf({ port });
  if (state.status === "current") {
    return { command: "daemon start", ok: true, result: { port: state.health.port, pid: state.health.pid } };
  }
  if (state.status === "stale") {
    const stopped = await stopStaleDaemon({ port, health: state.health });
    if (!stopped.ok) {
      return { command: "daemon start", ok: false, error: stopped.error };
    }
  }
  if (foreground) {
    const { startRunnerServer } = await import("../server");
    const server = await startRunnerServer({ port });
    for (const signal of shutdownSignals()) {
      process.once(signal, () => void server.shutdown());
    }
    console.error(`runner listening on http://${DAEMON_HOST}:${server.port} (pid ${server.pid}), Ctrl-C to stop`);
    await server.closed;
    process.exit(0);
  }
  const serverPath = fileURLToPath(new URL("../server.ts", import.meta.url));
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), serverPath], {
    // Windows: detached is what lets the daemon outlive this CLI (it is not put in libuv's kill-on-close job).
    detached: true,
    windowsHide: true,
    stdio: "ignore",
    env: { ...process.env, PORT: String(port) },
  });
  child.unref();
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const health = await fetchHealth(port);
    if (health !== null) {
      return { command: "daemon start", ok: true, result: { port: health.port, pid: health.pid } };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return {
    command: "daemon start",
    ok: false,
    error: { code: "daemon-start-timeout", message: `runner did not answer on port ${port} within ${START_TIMEOUT_MS} ms` },
  };
}
