#!/usr/bin/env node
// `npm test`: makes sure the demo stack is up (starts scripts/start.mjs detached when nothing is running),
// opens the dashboard, then runs the runner's `test` composite. The stack keeps running afterwards.
// Everything resolves from the repo root, whatever the current directory is. Cross-platform: no shell, no POSIX glob,
// no npx (the runner CLI runs as `node --import tsx`, so Windows needs no .cmd shim).
import { spawn, spawnSync } from "node:child_process";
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

// Same endpoints scripts/start.mjs waits on. `key` is the service name start.mjs knows (SENTRA_START_ONLY).
const probes = [
  { key: "app", label: "demo app", port: ports.app, url: `http://127.0.0.1:${ports.app}/__identity`, check: async (response) => (await response.json()).fixture === "sentra-demo-shop" },
  { key: "runner", label: "runner daemon", port: ports.runner, url: `http://127.0.0.1:${ports.runner}/health` },
  { key: "api", label: "API", port: ports.api, url: `http://localhost:${ports.api}/health` },
  { key: "dashboard", label: "dashboard", port: ports.dashboard, url: `http://localhost:${ports.dashboard}/` },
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
  return Promise.all(probes.map(async (probe) => ({ ...probe, up: await isUp(probe) })));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Listener identification. POSIX: lsof + ps. Windows: PowerShell Get-NetTCPConnection + Win32_Process (the cwd of
// another process is not readable there, so ownership falls back to the command line alone).
const IS_WINDOWS = process.platform === "win32";
const LOOKUP_TIMEOUT_MS = 15_000;
const STOP_WAIT_MS = 5_000;
// Command line (or cwd) fragments of Sentra services from ANY checkout. Used only by --replace-stale.
const STALE_PATTERNS = ["apps/runner/src/server.ts", "apps/runner/src/cli.ts daemon", "scripts/start.mjs", "verification-app/server.mjs", "demo-shop/server.mjs", ".demo/app/server.mjs"];

function run({ command, args }) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: LOOKUP_TIMEOUT_MS, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  return result.error || typeof result.stdout !== "string" ? "" : result.stdout;
}

function normalizePath({ text }) {
  const normalized = text.replace(/\\/g, "/").replace(/%20/g, " ");
  return IS_WINDOWS ? normalized.toLowerCase() : normalized;
}

function readWindowsListeners({ port }) {
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    `Get-NetTCPConnection -State Listen -LocalPort ${port} | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object {`,
    '  $p = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $_"',
    "  '' + $_ + [char]9 + ($p.CommandLine -replace '[\\r\\n\\t]', ' ')",
    "}",
  ].join("\n");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return run({ command: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded] })
    .split(/\r?\n/)
    .map((line) => /^(\d+)\t(.*)$/.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({ pid: Number(match[1]), command: match[2].trim(), cwd: null }));
}

function readPosixListeners({ port }) {
  const pidTexts = run({ command: "lsof", args: ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"] })
    .split(/\s+/)
    .filter((text) => /^\d+$/.test(text));
  return [...new Set(pidTexts)].map((pidText) => {
    const cwdLine = run({ command: "lsof", args: ["-a", "-p", pidText, "-d", "cwd", "-Fn"] })
      .split("\n")
      .find((line) => line.startsWith("n"));
    return {
      pid: Number(pidText),
      command: run({ command: "ps", args: ["-o", "command=", "-p", pidText] }).trim(),
      cwd: cwdLine === undefined ? null : cwdLine.slice(1),
    };
  });
}

function findListeners({ port }) {
  return IS_WINDOWS ? readWindowsListeners({ port }) : readPosixListeners({ port });
}

/** Ours when the command line or the working directory is inside this checkout. */
function isOwnedByThisCheckout({ listener }) {
  const root = normalizePath({ text: rootDir });
  const inside = (text) => {
    const normalized = normalizePath({ text });
    return normalized === root || normalized.includes(`${root}/`);
  };
  return inside(listener.command) || (listener.cwd !== null && inside(listener.cwd));
}

/** A Sentra service of any checkout: the runner, start.mjs, the demo app, the dashboard's vite. */
function isSentraService({ listener }) {
  const text = normalizePath({ text: `${listener.command} ${listener.cwd ?? ""}` });
  if (STALE_PATTERNS.some((pattern) => text.includes(pattern))) {
    return true;
  }
  const cwd = normalizePath({ text: listener.cwd ?? "" });
  const isVite = text.includes("/vite/bin/") || /\bvite(\.js)?(\s|$)/.test(text);
  return (isVite && (text.includes("apps/main-fe") || cwd.endsWith("apps/main-fe"))) || (cwd.endsWith(".demo/app") && text.includes("server.mjs"));
}

function stopCommand({ pid }) {
  return IS_WINDOWS ? `taskkill /PID ${pid} /T /F` : `kill ${pid}`;
}

function stopListener({ pid }) {
  if (IS_WINDOWS) {
    spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // already gone
  }
}

async function waitUntilFree({ port }) {
  const deadline = Date.now() + STOP_WAIT_MS;
  while (Date.now() < deadline) {
    if (findListeners({ port }).length === 0) {
      return true;
    }
    await sleep(200);
  }
  return false;
}

async function startStack({ missing }) {
  mkdirSync(stateDir, { recursive: true });
  const log = openSync(logPath, "a");
  const child = spawn(process.execPath, [path.join(rootDir, "scripts", "start.mjs")], {
    cwd: rootDir,
    env: missing.length === probes.length ? process.env : { ...process.env, SENTRA_START_ONLY: missing.map((probe) => probe.key).join(",") },
    detached: true,
    windowsHide: true,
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
    const state = await probeAll();
    if (missing.every((probe) => state.find((entry) => entry.key === probe.key)?.up)) {
      return child.pid;
    }
    await sleep(500);
  }
  throw new Error(`stack not healthy within ${STACK_TIMEOUT_MS / 1000}s; see ${logPath}`);
}

/** Agents run in linked git worktrees; only the main checkout auto-opens a browser tab. */
function isLinkedWorktree() {
  const result = spawnSync("git", ["rev-parse", "--git-dir", "--git-common-dir"], { cwd: rootDir, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  if (result.status !== 0) return false;
  const [gitDir, commonDir] = result.stdout.trim().split(/\r?\n/).map((dir) => path.resolve(rootDir, dir));
  return gitDir !== commonDir;
}

function openDashboard({ url }) {
  if (process.env.CI === "true" || process.env.SENTRA_NO_OPEN === "1" || isLinkedWorktree()) {
    return;
  }
  const opener =
    process.platform === "darwin"
      ? { command: "open", args: [url] }
      : process.platform === "win32"
        ? // explorer.exe hands the URL to the default browser without a cmd.exe parse step.
          { command: "explorer.exe", args: [url] }
        : { command: "xdg-open", args: [url] };
  try {
    const child = spawn(opener.command, opener.args, { stdio: "ignore", detached: true, windowsHide: true });
    child.on("error", () => console.log(`[test] could not open a browser; open ${url} yourself`));
    child.unref();
  } catch {
    console.log(`[test] could not open a browser; open ${url} yourself`);
  }
}

async function main() {
  const dashboardUrl = `http://localhost:${ports.dashboard}/`;
  const replaceStale = process.argv.includes("--replace-stale");
  const state = await probeAll();
  const blocked = [];
  for (const probe of state) {
    for (const listener of findListeners({ port: probe.port })) {
      if (isOwnedByThisCheckout({ listener })) {
        continue;
      }
      if (replaceStale && isSentraService({ listener })) {
        console.log(`[test] stopping stale ${probe.label} on port ${probe.port} (pid ${listener.pid}): ${listener.command}`);
        stopListener({ pid: listener.pid });
        if (await waitUntilFree({ port: probe.port })) {
          probe.up = false;
          continue;
        }
      }
      blocked.push({ probe, listener });
    }
  }
  if (blocked.length > 0) {
    for (const { probe, listener } of blocked) {
      console.error(`[test] port ${probe.port} (${probe.label}) is held by pid ${listener.pid}, not by this checkout (${rootDir}).`);
      console.error(`[test]   command: ${listener.command || "(unknown)"}`);
      if (listener.cwd !== null) {
        console.error(`[test]   cwd: ${listener.cwd}`);
      }
      console.error(`[test]   stop it: ${stopCommand({ pid: listener.pid })}`);
    }
    console.error(
      replaceStale
        ? "[test] --replace-stale only stops Sentra services (runner, start.mjs, demo app, dashboard vite); stop the rest yourself."
        : "[test] or retry with: npm test -- --replace-stale (stops Sentra services of any checkout)",
    );
    process.exit(1);
  }
  const missing = state.filter((entry) => !entry.up);
  if (missing.length === probes.length) {
    console.log("[test] no services running, starting the demo stack (scripts/start.mjs)");
  } else if (missing.length > 0) {
    const reused = state.filter((entry) => entry.up).map((entry) => entry.label);
    console.log(`[test] reusing: ${reused.join(", ")}. Starting: ${missing.map((entry) => entry.label).join(", ")}`);
  } else {
    console.log("[test] demo stack already running");
  }
  if (missing.length > 0) {
    const pid = await startStack({ missing });
    console.log(`[test] stack up (pid ${pid}, log ${path.relative(rootDir, logPath)}). It keeps running after the tests.`);
    console.log(`[test] stop it with: ${IS_WINDOWS ? `taskkill /PID ${pid} /T /F` : `kill -INT ${pid}`}`);
  }
  openDashboard({ url: dashboardUrl });
  console.log(`[test] dashboard ${dashboardUrl}`);

  const testsDir = path.join(rootDir, "demo", "tests");
  const testFiles = readdirSync(testsDir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => path.join(testsDir, name));
  if (testFiles.length === 0) {
    throw new Error(`no *.json test files in ${testsDir}`);
  }
  let tsxLoader;
  try {
    tsxLoader = import.meta.resolve("tsx");
  } catch {
    throw new Error("tsx is not installed. Run: npm install");
  }
  const child = spawn(
    process.execPath,
    [
      "--import",
      tsxLoader,
      path.join(rootDir, "apps", "runner", "src", "cli.ts"),
      "test",
      ...testFiles,
      "--app",
      `http://127.0.0.1:${ports.app}`,
      "--repo",
      path.join(rootDir, ".demo", "app"),
      ...process.argv.slice(2).filter((argument) => argument !== "--replace-stale"),
    ],
    { cwd: rootDir, stdio: "inherit", windowsHide: true, env: { ...process.env, INIT_CWD: rootDir } },
  );
  const code = await new Promise((resolve) => child.on("exit", (exitCode) => resolve(exitCode ?? 1)));
  process.exit(code);
}

main().catch((error) => {
  console.error(`[test] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
