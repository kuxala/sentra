// Repro child process entry. Loads one repro module from a hashed private copy, hands it the injected context and
// reports through IPC. Plain JavaScript: it runs under bare `node`, no tsx, no dependencies, no Playwright.
// Not an operating-system sandbox: the parent reviews the module source and the loader hook refuses imports, but a
// hostile module can still reach Node globals. The exit code is chosen here from the observation, never by the module.
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const EXIT = { expectedBehavior: 0, defectPresent: 1, unsupported: 20, observationError: 21, scriptError: 22, noCompletion: 23 };
const MAX_WAIT_MS = 10_000;
const MAX_PATTERN_CHARS = 200;

// Lifetime bound independent of the parent: a watchdog thread kills this process even while the module spins in a
// synchronous loop, and even after the daemon that forked it is gone.
const lifetimeMs = Number(process.env.SENTRA_REPRO_LIFETIME_MS);
if (Number.isFinite(lifetimeMs) && lifetimeMs > 0) {
  const watchdog = new Worker("const { workerData } = require('node:worker_threads'); setTimeout(() => process.kill(workerData.pid, 'SIGKILL'), workerData.ms);", {
    eval: true,
    workerData: { pid: process.pid, ms: lifetimeMs },
  });
  watchdog.unref();
}

const realExit = process.exit.bind(process);
const sendToParent = process.send.bind(process);
const modulePath = process.argv[2];
const info = JSON.parse(process.argv[3] ?? "null");

function post(message) {
  return new Promise((done) => sendToParent(message, () => done()));
}

async function finish({ message, code }) {
  if (message !== undefined) {
    await post(message);
  }
  realExit(code);
}

// Take away what a module could use to leave the harness. Best effort, see header.
for (const name of ["fetch", "WebSocket", "XMLHttpRequest", "EventSource", "Worker", "SharedWorker"]) {
  try {
    Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false });
  } catch {
    // property absent or locked: nothing to remove
  }
}
const refuse = (name) => () => {
  throw new Error(`${name} is not available to repro modules`);
};
for (const name of ["exit", "kill", "abort", "binding", "dlopen", "send", "chdir", "setuid", "setgid"]) {
  try {
    process[name] = refuse(`process.${name}`);
  } catch {
    // read-only on this runtime
  }
}

process.on("uncaughtException", (error) => {
  void finish({ message: { type: "module-error", message: `uncaught exception: ${String(error?.message ?? error).split("\n")[0]}` }, code: EXIT.scriptError });
});
process.on("unhandledRejection", (error) => {
  void finish({ message: { type: "module-error", message: `unhandled rejection: ${String(error?.message ?? error).split("\n")[0]}` }, code: EXIT.scriptError });
});

let nextId = 0;
const pending = new Map();
process.on("message", (message) => {
  if (message === null || typeof message !== "object" || typeof message.id !== "number") {
    return;
  }
  const waiter = pending.get(message.id);
  if (waiter === undefined) {
    return;
  }
  pending.delete(message.id);
  if (message.type === "result") {
    waiter.resolve(message.result);
  } else {
    waiter.reject(new Error(`step refused: ${message.reason}`));
  }
});

function runAction(action) {
  nextId += 1;
  const id = nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    sendToParent({ type: "action", id, action });
  });
}

function targetFor(target) {
  if (target === null || typeof target !== "object") {
    throw new Error("target must be { testId } | { selector } | { text } | { x, y }");
  }
  if (typeof target.testId === "string") {
    return { by: "selector", value: `[data-testid="${target.testId.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"]` };
  }
  if (typeof target.selector === "string") {
    return { by: "selector", value: target.selector };
  }
  if (typeof target.text === "string") {
    return { by: "text", value: target.text };
  }
  if (typeof target.x === "number" && typeof target.y === "number") {
    return { by: "point", x: target.x, y: target.y };
  }
  throw new Error("target must be { testId } | { selector } | { text } | { x, y }");
}

function base({ input, fallback }) {
  const fields = { instruction: typeof input?.instruction === "string" && input.instruction.length > 0 ? input.instruction : fallback };
  if (input?.expect !== undefined) {
    fields.expectation = input.expect;
  }
  return fields;
}

function describeTarget(target) {
  return JSON.stringify(target);
}

const context = Object.freeze({
  info: Object.freeze({ ...info }),
  open: (input) => runAction({ kind: "open", path: input?.path, ...base({ input, fallback: `open ${input?.path}` }) }),
  click: (input) => runAction({ kind: "click", target: targetFor(input?.target), ...base({ input, fallback: `click ${describeTarget(input?.target)}` }) }),
  doubleClick: (input) => runAction({ kind: "double-click", target: targetFor(input?.target), ...base({ input, fallback: `double-click ${describeTarget(input?.target)}` }) }),
  repeatClick: (input) =>
    runAction({
      kind: "repeat-click",
      target: targetFor(input?.target),
      count: input?.count,
      intervalMs: input?.intervalMs,
      ...base({ input, fallback: `repeat-click ${describeTarget(input?.target)}` }),
    }),
  type: (input) => runAction({ kind: "type", target: targetFor(input?.target), text: input?.text, ...base({ input, fallback: `type into ${describeTarget(input?.target)}` }) }),
  press: (input) => runAction({ kind: "press", key: input?.key, ...base({ input, fallback: `press ${input?.key}` }) }),
  back: (input) => runAction({ kind: "back", ...base({ input, fallback: "go back" }) }),
  reload: (input) => runAction({ kind: "reload", ...base({ input, fallback: "reload" }) }),
  snapshot: (input) => runAction({ kind: "snapshot", ...base({ input, fallback: "snapshot" }) }),
  check: (input) => runAction({ kind: "check", instruction: input?.instruction, expectation: input?.expect }),
  waitForTrigger: (input) => runAction({ kind: "condition-trigger", trigger: input?.trigger, ...base({ input, fallback: "wait for declared trigger" }) }),
  wait: async (input) => {
    const ms = input?.ms;
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0 || ms > MAX_WAIT_MS) {
      throw new Error(`wait needs 0..${MAX_WAIT_MS} ms`);
    }
    await new Promise((done) => setTimeout(done, ms));
  },
  extract: (input) => {
    if (typeof input?.text !== "string" || typeof input?.pattern !== "string" || input.pattern.length > MAX_PATTERN_CHARS) {
      throw new Error(`extract needs text and a pattern of at most ${MAX_PATTERN_CHARS} characters`);
    }
    const match = new RegExp(input.pattern).exec(input.text);
    return match === null ? null : (match[1] ?? match[0]);
  },
  conclude: (input) => {
    const expectationMatched = input?.expectation?.matched === true;
    const defectMatched = input?.defect?.matched === true;
    const common = {
      defectSignature: info.defectSignature,
      expectedObservation: input?.expectedObservation,
      measuredActual: input?.measuredActual ?? {},
      expectationCheck: { matched: expectationMatched, detail: String(input?.expectation?.detail ?? "") },
      defectCheck: { matched: defectMatched, detail: String(input?.defect?.detail ?? "") },
    };
    if (expectationMatched && !defectMatched) {
      return { result: "expected-behavior", ...common };
    }
    if (defectMatched && !expectationMatched) {
      return { result: "defect-present", ...common };
    }
    return {
      result: "error",
      ...common,
      reason: expectationMatched ? "ambiguous measurement: expectation and defect both matched" : "neither the expected behavior nor the defect matched, so the measurement says nothing about the stated defect",
    };
  },
  unsupported: (input) => ({
    result: "unsupported",
    defectSignature: info.defectSignature,
    expectedObservation: input?.expectedObservation,
    measuredActual: {},
    expectationCheck: { matched: false, detail: "not evaluated" },
    defectCheck: { matched: false, detail: "not evaluated" },
    reason: input?.reason,
  }),
});

function exitCodeFor(observation) {
  switch (observation?.result) {
    case "expected-behavior":
      return EXIT.expectedBehavior;
    case "defect-present":
      return EXIT.defectPresent;
    case "unsupported":
      return EXIT.unsupported;
    case "error":
      return EXIT.observationError;
    default:
      return EXIT.noCompletion;
  }
}

let loaded;
try {
  loaded = await import(pathToFileURL(modulePath).href);
} catch (error) {
  await finish({ message: { type: "module-error", message: `module failed to load: ${String(error?.message ?? error).split("\n")[0]}` }, code: EXIT.scriptError });
}
if (typeof loaded?.reproduce !== "function") {
  await finish({ message: { type: "module-error", message: "module must export an async function named reproduce" }, code: EXIT.scriptError });
}
try {
  const observation = await loaded.reproduce(context);
  await finish({ message: { type: "complete", observation }, code: exitCodeFor(observation) });
} catch (error) {
  await finish({ message: { type: "module-error", message: `module threw: ${String(error?.message ?? error).split("\n")[0]}` }, code: EXIT.scriptError });
}
