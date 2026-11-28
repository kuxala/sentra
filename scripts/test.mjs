#!/usr/bin/env node
// `npm test`: makes sure the demo stack is up (starts scripts/start.mjs detached when nothing is running),
// opens the dashboard, then runs the runner's `test` composite. The stack keeps running afterwards.
// Everything resolves from the repo root, whatever the current directory is.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stateDir = path.join(rootDir, ".demo");
const logPath = path.join(stateDir, "stack.log");
const pidPath = path.join(stateDir, "stack.pid");
const STACK_TIMEOUT_MS = 90_000;
const PROBE_TIMEOUT_MS = 1500;

function port({ name, fallback }) {
  const value = Number(process.env[name] ?? fallback);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : fallback;
}

const ports = {
  app: port({ name: "DEMO_APP_PORT", fallback: 5190 }),
  runner: port({ name: "SENTRA_RUNNER_PORT", fallback: 5182 }),
  api: port({ name: "API_PORT", fallback: 5181 }),
  dashboard: port({ name: "FE_PORT", fallback: 5180 }),
};

// Same endpoints scripts/start.mjs waits on.
const probes = [
  { key: "demo app", url: `http://127.0.0.1:${ports.app}/__identity`, check: async (response) => (await response.json()).fixture === "sentra-verification-app" },
  { key: "runner daemon", url: `http://127.0.0.1:${ports.runner}/health` },
  { key: "API", url: `http://localhost:${ports.api}/health` },
  { key: "dashboard", url: `http://localhost:${ports.dashboard}/` },
];

async function isUp({ url, check }) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return response.ok && (check === undefined || (await check(response)));
  } catch {
    return false;
  }
}

async function probeAll() {
  return Promise.all(probes.map(async (probe) => ({ key: probe.key, up: await isUp(probe) })));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startStack() {
  mkdirSync(stateDir, { recursive: true });
  const log = openSync(logPath, "a");
  const child = spawn(process.execPath, [path.join(rootDir, "scripts", "start.mjs")], {
    cwd: rootDir,
    env: process.env,
    detached: true,
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  let exited = false;
  child.on("exit", () => {
    exited = true;
  });
  child.unref();
  writeFileSync(pidPath, String(child.pid));
  const deadline = Date.now() + STACK_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`scripts/start.mjs exited early; see ${logPath}`);
    }
    if ((await probeAll()).every((entry) => entry.up)) {
      return child.pid;
    }
    await sleep(500);
  }
  throw new Error(`stack not healthy within ${STACK_TIMEOUT_MS / 1000}s; see ${logPath}`);
}

function openDashboard({ url }) {
  if (process.env.CI === "true" || process.env.SENTRA_NO_OPEN === "1") {
    return;
  }
  const opener =
    process.platform === "darwin"
      ? { command: "open", args: [url] }
      : process.platform === "win32"
        ? { command: "cmd", args: ["/c", "start", "", url] }
        : { command: "xdg-open", args: [url] };
  try {
    const child = spawn(opener.command, opener.args, { stdio: "ignore", detached: true });
    child.on("error", () => console.log(`[test] could not open a browser; open ${url} yourself`));
    child.unref();
  } catch {
    console.log(`[test] could not open a browser; open ${url} yourself`);
  }
}

async function main() {
  const dashboardUrl = `http://localhost:${ports.dashboard}/`;
  const state = await probeAll();
  const down = state.filter((entry) => !entry.up).map((entry) => entry.key);
  if (down.length === probes.length) {
    console.log("[test] no services running, starting the demo stack (scripts/start.mjs)");
    const pid = await startStack();
    console.log(`[test] stack up (pid ${pid}, log ${path.relative(rootDir, logPath)}). It keeps running after the tests.`);
    console.log(`[test] stop it with: kill -INT ${pid}   (Windows: taskkill /PID ${pid} /T /F)`);
  } else if (down.length > 0) {
    console.error(`[test] part of the stack is running; not running: ${down.join(", ")}. Stop the rest or start it with npm start, then retry.`);
    process.exit(1);
  } else {
    console.log("[test] demo stack already running");
  }
  openDashboard({ url: dashboardUrl });
  console.log(`[test] dashboard ${dashboardUrl}`);

  const testsDir = path.join(rootDir, "demo", "tests");
  const testFiles = readdirSync(testsDir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => path.join(testsDir, name));
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  const child = spawn(
    npx,
    [
      "tsx",
      path.join(rootDir, "apps", "runner", "src", "cli.ts"),
      "test",
      ...testFiles,
      "--app",
      `http://127.0.0.1:${ports.app}`,
      "--repo",
      path.join(rootDir, ".demo", "app"),
      ...process.argv.slice(2),
    ],
    { cwd: rootDir, stdio: "inherit", env: { ...process.env, INIT_CWD: rootDir } },
  );
  const code = await new Promise((resolve) => child.on("exit", (exitCode) => resolve(exitCode ?? 1)));
  process.exit(code);
}

main().catch((error) => {
  console.error(`[test] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
