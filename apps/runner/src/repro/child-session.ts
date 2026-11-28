import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ScenarioActionSchema } from "@sentra/contracts";
import type { ScenarioAction } from "@sentra/contracts";
import type { StepExecution } from "../browser/execute-step";
import { redactText } from "../browser/redact";
import type { ChildEnd, ChildReport } from "./decide-outcome";
import type { ChildMessage, ParentMessage, ReproInfo, ReproStepResult } from "./context";

const CHILD_ENTRY = fileURLToPath(new URL("./harness-child.mjs", import.meta.url));
const HOOK_REGISTRATION = pathToFileURL(fileURLToPath(new URL("./register-hooks.mjs", import.meta.url))).href;
const MAX_ACTIONS = 200;
const OUTPUT_KEEP_CHARS = 4_000;
const OUTPUT_TAIL_CHARS = 2_000;
const CHILD_HEAP_MB = 256;

export interface RunReproChildParams {
  /** Private, hashed copy of the module. */
  modulePath: string;
  info: ReproInfo;
  timeoutMs: number;
  signal: AbortSignal;
  /** Executes one validated action through the runner's step executor. Never gives the child a page. */
  executeAction(action: ScenarioAction): Promise<StepExecution>;
}

export interface ReproChildRun {
  end: ChildEnd;
  report: ChildReport;
  stepsExecuted: number;
  navigationRefused: string | null;
  infrastructureError: string | null;
  outputTail: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readChildMessage(raw: unknown): ChildMessage | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (raw.type === "action" && typeof raw.id === "number") {
    return { type: "action", id: raw.id, action: raw.action };
  }
  if (raw.type === "complete") {
    return { type: "complete", observation: raw.observation };
  }
  if (raw.type === "module-error" && typeof raw.message === "string") {
    return { type: "module-error", message: raw.message };
  }
  return null;
}

export function toStepResult({ execution }: { execution: StepExecution }): ReproStepResult {
  const { entry } = execution;
  return {
    stepIndex: entry.stepIndex,
    ok: entry.errorText === null,
    errorText: entry.errorText,
    expectationMet: entry.expectationMet,
    currentUrl: entry.currentUrl,
    title: execution.title,
    snapshot: execution.snapshot,
    screenshot: entry.screenshot,
    errors: entry.errors.map((error) => `${error.injected ? "[injected] " : ""}${error.kind}: ${error.text}`),
  };
}

function send({ child, message }: { child: ChildProcess; message: ParentMessage }): void {
  try {
    child.send(message);
  } catch {
    // The child is already gone; its end is reported through the exit path.
  }
}

/**
 * Runs one repro module in a bounded child process. The child gets IPC only: every action it asks for is validated
 * against `ScenarioActionSchema` and executed by the runner's step executor on the runner-owned session, so the
 * module never holds a page, context, endpoint, base URL or process control.
 */
export async function runReproChild(params: RunReproChildParams): Promise<ReproChildRun> {
  const { modulePath, info, timeoutMs, signal, executeAction } = params;
  const child = fork(CHILD_ENTRY, [modulePath, JSON.stringify(info)], {
    execArgv: ["--import", HOOK_REGISTRATION, `--max-old-space-size=${CHILD_HEAP_MB}`],
    env: { SENTRA_REPRO_MODULE_URL: pathToFileURL(modulePath).href },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });

  let output = "";
  const collect = (chunk: Buffer): void => {
    output = `${output}${chunk.toString("utf8")}`.slice(-OUTPUT_KEEP_CHARS);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);

  let forced: ChildEnd | null = null;
  let report: ChildReport = { kind: "none" };
  let stepsExecuted = 0;
  let navigationRefused: string | null = null;
  let infrastructureError: string | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  const stop = ({ end }: { end: ChildEnd }): void => {
    if (forced === null) {
      forced = end;
    }
    child.kill("SIGKILL");
  };

  const handleAction = async ({ id, action }: { id: number; action: unknown }): Promise<void> => {
    if (forced !== null) {
      send({ child, message: { type: "refused", id, reason: "attempt is ending" } });
      return;
    }
    if (stepsExecuted >= MAX_ACTIONS) {
      send({ child, message: { type: "refused", id, reason: `at most ${MAX_ACTIONS} steps per attempt` } });
      return;
    }
    const parsed = ScenarioActionSchema.safeParse(action);
    if (!parsed.success) {
      send({ child, message: { type: "refused", id, reason: `invalid action: ${parsed.error.issues[0]?.message ?? "unknown"}` } });
      return;
    }
    try {
      const execution = await executeAction(parsed.data);
      stepsExecuted += 1;
      if (navigationRefused === null && execution.entry.errorText?.startsWith("navigation refused") === true) {
        navigationRefused = execution.entry.errorText;
      }
      send({ child, message: { type: "result", id, result: toStepResult({ execution }) } });
    } catch (error) {
      infrastructureError = error instanceof Error ? error.message.split("\n")[0] ?? "step failed" : String(error);
      send({ child, message: { type: "refused", id, reason: "harness could not record the step" } });
      stop({ end: { kind: "cancelled", reason: "harness failure" } });
    }
  };

  child.on("message", (raw: unknown) => {
    const message = readChildMessage(raw);
    if (message === null) {
      return;
    }
    if (message.type === "action") {
      chain = chain.then(() => handleAction({ id: message.id, action: message.action }));
    } else if (message.type === "complete") {
      report = { kind: "complete", observation: message.observation };
    } else {
      report = { kind: "module-error", message: message.message };
    }
  });

  const onAbort = (): void => stop({ end: { kind: "cancelled", reason: "run stopped or its deadline passed" } });
  if (signal.aborted) {
    onAbort();
  }
  signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => stop({ end: { kind: "timeout", timeoutMs } }), timeoutMs);

  const natural = await new Promise<ChildEnd>((resolve) => {
    let closed: ChildEnd | null = null;
    let disconnected = !child.connected;
    const settle = (): void => {
      if (closed !== null && disconnected) {
        resolve(closed);
      }
    };
    child.once("error", (error) => resolve({ kind: "spawn-error", message: error.message }));
    child.once("close", (exitCode, exitSignal) => {
      closed = { kind: "exited", exitCode, signal: exitSignal };
      settle();
    });
    child.once("disconnect", () => {
      disconnected = true;
      settle();
    });
    settle();
  });

  clearTimeout(timer);
  signal.removeEventListener("abort", onAbort);
  await chain;

  return {
    end: forced ?? natural,
    report,
    stepsExecuted,
    navigationRefused,
    infrastructureError,
    outputTail: redactText(output.slice(-OUTPUT_TAIL_CHARS)),
  };
}
