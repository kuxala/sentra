import type { DetectedApp } from "@sentra/contracts";
import { IS_WINDOWS, killWindowsTree, startCommandProcess, substitutePort, waitForApp } from "@sentra/runner/public";
import type { StartedProcess, StartProcessResult } from "@sentra/runner/public";

/**
 * Starts the user's app for a CLI run and stops exactly the process tree this module started.
 *
 * The start command goes through the runner's `startCommandProcess` (shell, own process group, `PORT`
 * in the environment), so the CLI and the runner share one launch model. Stopping mirrors
 * `scripts/start.mjs`: `taskkill /T /F` on Windows, SIGTERM to the group then SIGKILL after a grace
 * period on POSIX. Nothing else on the machine is touched.
 */

/** Same list as `CliConfigSchema.startCommand`: the command must survive a shell unchanged. */
const SHELL_METACHARACTERS = /[;&|<>$()`\r\n]/;

/** How long the app gets to exit after SIGTERM before the group is killed. */
const KILL_GRACE_MS = 5_000;

export interface StartAppParams {
  /** `startCommandTemplate` carries `{port}`; `appDir` is the working directory. */
  app: DetectedApp;
  port: number;
  /** Path on the app's origin that proves it answers, from `sentra.config.json`. */
  readyPath: string;
  timeoutMs: number;
}

export interface StartedApp {
  kind: "started";
  /** Origin without a trailing slash: `http://localhost:<port>`. */
  url: string;
  /** Root of the started process tree. */
  pid: number;
  /** Stops the tree this call started. Idempotent. */
  stop(): Promise<void>;
}

export interface FailedAppStart {
  kind: "failed";
  reason: string;
  /** Last output lines of the start command, oldest first. Empty when nothing was spawned. */
  tail: string[];
}

export type StartAppResult = StartedApp | FailedAppStart;

interface SpawnStartCommandParams {
  command: string;
  cwd: string;
  port: number;
}

interface StopProcessTreeParams {
  started: StartedProcess;
  pid: number;
}

interface TailLinesParams {
  started: StartedProcess;
}

interface SettlesWithinParams {
  settled: Promise<unknown>;
  timeoutMs: number;
}

/**
 * `startCommandProcess` copies `process.env` at spawn time, so `BROWSER=none` is set only around the
 * spawn: Create React App otherwise opens its own tab and fights the CLI's browser choice.
 */
function spawnStartCommand({ command, cwd, port }: SpawnStartCommandParams): StartProcessResult {
  const previous = process.env.BROWSER;
  process.env.BROWSER = "none";
  try {
    return startCommandProcess({ command, cwd, port });
  } finally {
    if (previous === undefined) {
      delete process.env.BROWSER;
    } else {
      process.env.BROWSER = previous;
    }
  }
}

/** True when the promise settled before the timeout; a settled promise clears the timer. */
function settlesWithin({ settled, timeoutMs }: SettlesWithinParams): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    void settled.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

function tailLines({ started }: TailLinesParams): string[] {
  const text = started.tail.text();
  return text === "" ? [] : text.split("\n");
}

async function stopProcessTree({ started, pid }: StopProcessTreeParams): Promise<void> {
  if (IS_WINDOWS) {
    // Windows has no process groups; the start command is a tree rooted at `pid` (see platform.ts).
    killWindowsTree({ pid });
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // The group is already gone.
  }
  const exitedInTime = await settlesWithin({ settled: started.exited, timeoutMs: KILL_GRACE_MS });
  if (!exitedInTime) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // The group is already gone.
    }
  }
}

/**
 * Starts the detected app and waits until it answers `readyPath`. A start command that exits early
 * fails the wait immediately instead of burning the whole timeout. On failure the process tree is
 * stopped before the result is returned.
 */
export async function startApp({ app, port, readyPath, timeoutMs }: StartAppParams): Promise<StartAppResult> {
  if (SHELL_METACHARACTERS.test(app.startCommandTemplate)) {
    return {
      kind: "failed",
      reason: "the start command contains shell metacharacters; refusing to run it",
      tail: [],
    };
  }

  const command = substitutePort({ command: app.startCommandTemplate, port });
  const url = `http://localhost:${port}`;
  const started = spawnStartCommand({ command, cwd: app.appDir, port });
  if (!started.started) {
    return { kind: "failed", reason: started.reason, tail: [] };
  }

  const child = started.process;
  const pid = child.identity.pid;
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    await stopProcessTree({ started: child, pid });
  };

  const answered = await waitForApp({ url: `${url}${readyPath}`, timeoutMs, started: child });
  if (!answered.answered) {
    await stop();
    return { kind: "failed", reason: answered.detail, tail: tailLines({ started: child }) };
  }

  return { kind: "started", url, pid, stop };
}
