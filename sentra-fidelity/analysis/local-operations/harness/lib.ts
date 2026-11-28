/**
 * Shared instrumentation for the local-operations study.
 *
 * Deliberately reads (never writes) the product code and the public development fixture. The
 * subject imports are relative because `@sentra/runner` exposes no library entry point; this folder
 * is analysis tooling, not product code.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import os from "node:os";
import type { Page } from "playwright";

const execFileAsync = promisify(execFile);

export const analysisRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const repoRoot = resolve(analysisRoot, "..", "..", "..");
export const fixtureDir = join(repoRoot, "apps", "runner", "test-fixtures", "verification-app");
export const rawDir = join(analysisRoot, "raw");
export const tmpDir = join(rawDir, "tmp");

export const SUBJECT_PATHS = ["apps/runner/src", "packages/contracts/src", "apps/runner/test-fixtures/verification-app"];

export interface FixtureInstance {
  baseUrl: string;
  port: number;
  pid: number;
  instanceId: string;
  stop(): Promise<{ stopped: boolean; ms: number }>;
}

export interface HostSnapshot {
  at: string;
  loadAverage: [number, number, number];
  freeMiB: number;
  inactiveMiB: number;
  purgeableMiB: number;
  reclaimableMiB: number;
  swapUsedMiB: number | null;
  compressedMiB: number;
  developerChromeProcesses: number;
  topCpu: Array<{ pid: number; cpu: number; command: string }>;
}

export interface StatSummary {
  n: number;
  min: number;
  median: number;
  mean: number;
  p95: number;
  max: number;
  cv: number;
}

export interface ExecutionTimings {
  navigationMs: number;
  interactionsMs: number;
  screenshotMs: number;
  totalMs: number;
}

export type WorkloadResult =
  | { ok: true; timings: ExecutionTimings; screenshotBytes: number; orderId: string }
  | { ok: false; error: string; timings: ExecutionTimings | null };

const PAGE_SIZE_BYTES = 16384;

export function ensureDirs(): void {
  for (const path of [rawDir, tmpDir]) {
    mkdirSync(path, { recursive: true });
  }
}

export function writeJson({ name, value }: { name: string; value: unknown }): string {
  ensureDirs();
  const path = join(rawDir, name);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  return path;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function digestOfTree({ paths }: { paths: string[] }): string {
  const hash = createHash("sha256");
  const walk = (path: string): void => {
    const absolute = join(repoRoot, path);
    const entries = readdirSync(absolute, { withFileTypes: true }).sort((left, right) => (left.name < right.name ? -1 : 1));
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) {
        walk(child);
      } else {
        hash.update(child);
        hash.update(readFileSync(join(repoRoot, child)));
      }
    }
  };
  for (const path of paths) {
    walk(path);
  }
  return hash.digest("hex");
}

/** The measured subject must not change under a run; a moving tree means the numbers mix versions. */
export function assertSubjectStable({ expected }: { expected: Record<string, string> }): void {
  for (const [path, digest] of Object.entries(expected)) {
    const current = digestOfTree({ paths: [path] });
    if (current !== digest) {
      throw new Error(`subject changed during the study: ${path} ${digest} -> ${current}`);
    }
  }
}

export async function freePort(): Promise<number> {
  return new Promise<number>((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen({ port: 0, host: "127.0.0.1", exclusive: true }, () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        fail(new Error("no ephemeral port"));
        return;
      }
      server.close(() => done(address.port));
    });
  });
}

/** Starts one disposable fixture instance (own port, own in-memory state) and waits until it answers. */
export async function startFixture({ seed, timeoutMs = 10_000 }: { seed: string; timeoutMs?: number }): Promise<FixtureInstance> {
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, [join(fixtureDir, "server.mjs"), "--port", String(port), "--seed", seed], {
    cwd: fixtureDir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const baseUrl = `http://127.0.0.1:${port}/`;
  const deadline = Date.now() + timeoutMs;
  let identity: { instanceId: string } | null = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`fixture exited early with ${child.exitCode}`);
    }
    try {
      const response = await fetch(new URL("__identity", baseUrl), { signal: AbortSignal.timeout(500) });
      if (response.ok) {
        identity = (await response.json()) as { instanceId: string };
        break;
      }
    } catch {
      // not listening yet
    }
    await sleep({ ms: 25 });
  }
  if (identity === null || child.pid === undefined) {
    child.kill("SIGKILL");
    throw new Error(`fixture did not answer on ${baseUrl}`);
  }
  let stopped = false;
  return {
    baseUrl,
    port,
    pid: child.pid,
    instanceId: identity.instanceId,
    async stop(): Promise<{ stopped: boolean; ms: number }> {
      const started = performance.now();
      if (stopped) {
        return { stopped: true, ms: 0 };
      }
      stopped = true;
      const exited = new Promise<void>((done) => child.once("exit", () => done()));
      child.kill("SIGTERM");
      const raced = await Promise.race([
        exited.then(() => true),
        sleep({ ms: 3_000 }).then(() => false),
      ]);
      if (!raced) {
        child.kill("SIGKILL");
        await exited;
      }
      return { stopped: true, ms: performance.now() - started };
    },
  };
}

export async function fixtureCounters({ baseUrl }: { baseUrl: string }): Promise<{ ordersCreated: number; apiRequests: number }> {
  const response = await fetch(new URL("__state", baseUrl), { signal: AbortSignal.timeout(2_000) });
  const body = (await response.json()) as { counters: { ordersCreated: number; apiRequests: number } };
  return body.counters;
}

export function sleep({ ms }: { ms: number }): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * The frozen workload: navigate, assert the catalog, add an item, place an order, wait for the
 * server-assigned id, capture a screenshot. Real interactions and assertions, not open tabs.
 */
export async function runWorkload({ page, baseUrl }: { page: Page; baseUrl: string }): Promise<WorkloadResult> {
  const startedAt = performance.now();
  let navigationMs = 0;
  let interactionsMs = 0;
  let screenshotMs = 0;
  try {
    page.setDefaultTimeout(10_000);
    const response = await page.goto(new URL("flow-a", baseUrl).href, { waitUntil: "load" });
    navigationMs = performance.now() - startedAt;
    if (response === null || response.status() >= 400) {
      return { ok: false, error: `load answered ${response?.status() ?? "no response"}`, timings: null };
    }
    const interactionsStarted = performance.now();
    await page.click("#catalog-load");
    await page.waitForFunction(() => document.querySelector("#catalog-status")?.textContent === "loaded 3");
    await page.click('[data-testid="add-widget"]');
    await page.waitForFunction(() => (document.querySelector('[data-testid="cart-lines"]')?.textContent ?? "").includes("Widget x1"));
    await page.click("#order-place");
    await page.waitForFunction(() => /^placed ORD-/.test(document.querySelector("#order-status")?.textContent ?? ""));
    interactionsMs = performance.now() - interactionsStarted;
    const screenshotStarted = performance.now();
    const png = await page.screenshot({ type: "png" });
    screenshotMs = performance.now() - screenshotStarted;
    if (png.byteLength <= 1_000) {
      return { ok: false, error: `screenshot only ${png.byteLength} bytes`, timings: null };
    }
    const orderText = (await page.locator("#order-status").textContent()) ?? "";
    const orderId = /placed (ORD-\d+)/.exec(orderText)?.[1] ?? "unknown";
    return {
      ok: true,
      screenshotBytes: png.byteLength,
      orderId,
      timings: {
        navigationMs,
        interactionsMs,
        screenshotMs,
        totalMs: performance.now() - startedAt,
      },
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? `${error.name}: ${error.message.split("\n")[0] ?? ""}` : String(error),
      timings: { navigationMs, interactionsMs, screenshotMs, totalMs: performance.now() - startedAt },
    };
  }
}

function vmStatPages(): Map<string, number> {
  const output = execFileSync("vm_stat", { encoding: "utf8" });
  const pages = new Map<string, number>();
  for (const line of output.split("\n")) {
    const match = /^"?([^":]+)"?:\s+(\d+)\./.exec(line);
    if (match !== null && match[1] !== undefined && match[2] !== undefined) {
      pages.set(match[1].trim(), Number(match[2]));
    }
  }
  return pages;
}

export function hostMemory(): { freeMiB: number; inactiveMiB: number; purgeableMiB: number; reclaimableMiB: number; compressedMiB: number } {
  const pages = vmStatPages();
  const free = (pages.get("Pages free") ?? 0) * PAGE_SIZE_BYTES;
  const inactive = (pages.get("Pages inactive") ?? 0) * PAGE_SIZE_BYTES;
  const purgeable = (pages.get("Pages purgeable") ?? 0) * PAGE_SIZE_BYTES;
  const speculative = (pages.get("Pages speculative") ?? 0) * PAGE_SIZE_BYTES;
  const compressor = (pages.get("Pages occupied by compressor") ?? 0) * PAGE_SIZE_BYTES;
  const mib = (bytes: number): number => Math.round((bytes / (1024 * 1024)) * 10) / 10;
  return {
    freeMiB: mib(free),
    inactiveMiB: mib(inactive),
    purgeableMiB: mib(purgeable),
    reclaimableMiB: mib(free + inactive + purgeable + speculative),
    compressedMiB: mib(compressor),
  };
}

export async function swapUsedMiB(): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync("sysctl", ["-n", "vm.swapusage"], { encoding: "utf8" });
    const match = /used = ([\d.]+)([MGK])/.exec(stdout);
    if (match === null || match[1] === undefined || match[2] === undefined) {
      return null;
    }
    const value = Number(match[1]);
    return match[2] === "G" ? value * 1024 : match[2] === "K" ? value / 1024 : value;
  } catch {
    return null;
  }
}

async function topCpuConsumers(): Promise<Array<{ pid: number; cpu: number; command: string }>> {
  const { stdout } = await execFileAsync("ps", ["-Ao", "pid=,%cpu=,comm="], { encoding: "utf8" });
  return stdout
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+([\d.]+)\s+(.*)$/.exec(line);
      if (match === null || match[1] === undefined || match[2] === undefined || match[3] === undefined) {
        return [];
      }
      return [{ pid: Number(match[1]), cpu: Number(match[2]), command: match[3] }];
    })
    .sort((left, right) => right.cpu - left.cpu)
    .slice(0, 5);
}

/** Observed confounders; nothing here is created or stopped by the study. */
export async function hostSnapshot(): Promise<HostSnapshot> {
  const load = os.loadavg();
  const memory = hostMemory();
  const { stdout } = await execFileAsync("ps", ["-Ao", "comm="], { encoding: "utf8" });
  const developerChrome = stdout.split("\n").filter((line) => line.includes("Google Chrome") || line.includes("/Google Chrome.app/")).length;
  return {
    at: nowIso(),
    loadAverage: [load[0] ?? 0, load[1] ?? 0, load[2] ?? 0],
    ...memory,
    swapUsedMiB: await swapUsedMiB(),
    developerChromeProcesses: developerChrome,
    topCpu: await topCpuConsumers(),
  };
}

/** Node process start-to-exit latency: a cheap host-responsiveness probe that touches no product code. */
export async function spawnLatencyMs({ samples = 10 }: { samples?: number }): Promise<number[]> {
  const values: number[] = [];
  for (let index = 0; index < samples; index += 1) {
    const started = performance.now();
    await new Promise<void>((done, fail) => {
      const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
      child.once("exit", () => done());
      child.once("error", fail);
    });
    values.push(performance.now() - started);
  }
  return values;
}

export function summarize(values: number[]): StatSummary {
  if (values.length === 0) {
    return { n: 0, min: 0, median: 0, mean: 0, p95: 0, max: 0, cv: 0 };
  }
  const sorted = [...values].sort((left, right) => left - right);
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  const variance = values.reduce((total, value) => total + (value - mean) ** 2, 0) / values.length;
  const at = (fraction: number): number => sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))] ?? 0;
  return {
    n: values.length,
    min: round(sorted[0] ?? 0),
    median: round(at(0.5)),
    mean: round(mean),
    p95: round(at(0.95)),
    max: round(sorted[sorted.length - 1] ?? 0),
    cv: mean === 0 ? 0 : round((Math.sqrt(variance) / mean) * 100),
  };
}

export function round(value: number): number {
  return Math.round(value * 10) / 10;
}

export function median(values: number[]): number {
  return summarize(values).median;
}

export interface BrowserMenu {
  pid: number;
  command: string;
}

/** Browser-family descendants of this process, found the same way the runner's engine journal does. */
export async function browserChildren(): Promise<BrowserMenu[]> {
  const { stdout } = await execFileAsync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" });
  const rows = stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match === null || match[1] === undefined || match[2] === undefined || match[3] === undefined) {
      return [];
    }
    return [{ pid: Number(match[1]), parentPid: Number(match[2]), command: match[3] }];
  });
  const mine = new Set<number>([process.pid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (mine.has(row.parentPid) && !mine.has(row.pid)) {
        mine.add(row.pid);
        changed = true;
      }
    }
  }
  return rows
    .filter((row) => mine.has(row.pid) && row.pid !== process.pid && /headless_shell|Chromium|chrome-headless/i.test(row.command))
    .map((row) => ({ pid: row.pid, command: row.command.slice(0, 200) }));
}

export async function countChromeFamily(): Promise<number> {
  const { stdout } = await execFileAsync("ps", ["-Ao", "command="], { encoding: "utf8" });
  return stdout.split("\n").filter((line) => /headless_shell|Chromium\.app|chrome_crashpad/.test(line)).length;
}
