/**
 * Topology comparison at the declared ceiling N=4: one shared browser with N fresh contexts (the
 * runner's pool topology) versus N separate browser processes, each with one fresh context.
 *
 * Both arms run the identical workload, each execution on its own disposable fixture instance.
 */
import type { Browser, BrowserContext, Page } from "playwright";
import { BrowserPool, contextOptionsFor } from "../../../../apps/runner/src/browser/pool";
import { startLocalChromium } from "../../../../apps/runner/src/browser/local-browser";
import { getBuiltInProfile } from "../../../../apps/runner/src/browser/profiles";
import { sampleProcessTree, summarizeSamples, TreeSampler } from "../../../../apps/runner/src/run/telemetry";
import type { BrowserProfile } from "@sentra/contracts";
import {
  assertSubjectStable,
  browserChildren,
  digestOfTree,
  hostMemory,
  hostSnapshot,
  nowIso,
  round,
  runWorkload,
  sleep,
  startFixture,
  SUBJECT_PATHS,
  summarize,
  writeJson,
} from "./lib";
import type { HostSnapshot, WorkloadResult } from "./lib";

const TIER = 4;
const REPS = 5;
const PROFILE_IDS = ["desktop-baseline", "mobile-layout", "slow-connection", "service-failure", "impatient-user"];

interface ExecutionSample {
  index: number;
  profileId: string;
  fixtureStartMs: number;
  fixtureStopMs: number;
  setupMs: number;
  launchMs: number | null;
  workload: WorkloadResult;
  teardownMs: number;
}

interface ArmRun {
  arm: "shared" | "separate";
  rep: number;
  wallMs: number;
  executions: ExecutionSample[];
  peakRssMiB: number | null;
  meanCpuPercent: number | null;
  peakIntervalCpuPercent: number | null;
  engineBrowsersStarted: number;
  peakContexts: number;
  peakPages: number;
  contextCount: number;
  pageCount: number;
  hostBefore: HostSnapshot;
  hostAfter: HostSnapshot;
  minReclaimableMiB: number;
  leftoverBrowserProcesses: number;
}

function profileAt(index: number): BrowserProfile {
  const id = PROFILE_IDS[index % PROFILE_IDS.length] ?? "desktop-baseline";
  const profile = getBuiltInProfile(id);
  if (profile === undefined) {
    throw new Error(`missing built-in profile ${id}`);
  }
  return profile;
}

async function oneExecution({
  index,
  rep,
  open,
}: {
  index: number;
  rep: number;
  open: (profile: BrowserProfile) => Promise<{ page: Page; launchMs: number | null; close: () => Promise<void> }>;
}): Promise<ExecutionSample> {
  const profile = profileAt(index);
  const fixtureStarted = performance.now();
  const fixture = await startFixture({ seed: `topology-${rep}-${index}` });
  const fixtureStartMs = performance.now() - fixtureStarted;
  const setupStarted = performance.now();
  const opened = await open(profile);
  const setupMs = performance.now() - setupStarted;
  const workload = await runWorkload({ page: opened.page, baseUrl: fixture.baseUrl });
  const teardownStarted = performance.now();
  await opened.close();
  const teardownMs = performance.now() - teardownStarted;
  const fixtureStop = await fixture.stop();
  return {
    index,
    profileId: profile.id,
    fixtureStartMs: round(fixtureStartMs),
    fixtureStopMs: round(fixtureStop.ms),
    setupMs: round(setupMs),
    launchMs: opened.launchMs === null ? null : round(opened.launchMs),
    workload,
    teardownMs: round(teardownMs),
  };
}

async function measureShared({ rep }: { rep: number }): Promise<ArmRun> {
  const hostBefore = await hostSnapshot();
  let minReclaimable = Number.POSITIVE_INFINITY;
  const hostSampler = setInterval(() => {
    minReclaimable = Math.min(minReclaimable, hostMemory().reclaimableMiB);
  }, 250);
  const pool = new BrowserPool();
  pool.setSlotLimit(TIER);
  const baseline = await sampleProcessTree({ rootPid: process.pid });
  const sampler = new TreeSampler(process.pid, 200);
  sampler.start();
  const startedAt = Date.now();
  const executions = await Promise.all(
    Array.from({ length: TIER }, (_, index) =>
      oneExecution({
        index,
        rep,
        open: async (profile) => {
          const pooled = await pool.openContext({ profile, attemptId: `shared-${rep}-${index}` });
          // Same page accounting the execution session performs on its context's page.
          pool.pageOpened();
          const page = await pooled.context.newPage();
          page.once("close", () => pool.pageClosed());
          return {
            page,
            launchMs: null,
            close: async () => {
              await page.close().catch(() => undefined);
              await pooled.close();
            },
          };
        },
      }),
    ),
  );
  const wallMs = Date.now() - startedAt;
  const samples = await sampler.stop();
  const stats = pool.stats();
  await pool.shutdown();
  clearInterval(hostSampler);
  const telemetry = summarizeSamples({ baseline, samples, wallMs });
  const hostAfter = await hostSnapshot();
  const leftover = await browserChildren();
  if (leftover.length > 0) {
    throw new Error(`shared arm rep ${rep}: ${leftover.length} browser process(es) survived pool shutdown`);
  }
  if (stats.openContexts !== 0) {
    throw new Error(`shared arm rep ${rep}: ${stats.openContexts} context(s) still open`);
  }
  return {
    arm: "shared",
    rep,
    wallMs,
    executions,
    peakRssMiB: telemetry.peakRssSumMiB === null ? null : round(telemetry.peakRssSumMiB),
    meanCpuPercent: telemetry.meanCpuPercent === null ? null : round(telemetry.meanCpuPercent),
    peakIntervalCpuPercent: telemetry.peakIntervalCpuPercent === null ? null : round(telemetry.peakIntervalCpuPercent),
    engineBrowsersStarted: stats.engineBrowsersStarted,
    peakContexts: stats.peakContexts,
    peakPages: stats.peakPages,
    contextCount: stats.peakContexts,
    pageCount: stats.peakPages,
    hostBefore,
    hostAfter,
    minReclaimableMiB: round(minReclaimable),
    leftoverBrowserProcesses: leftover.length,
  };
}

async function measureSeparate({ rep }: { rep: number }): Promise<ArmRun> {
  const hostBefore = await hostSnapshot();
  let minReclaimable = Number.POSITIVE_INFINITY;
  const hostSampler = setInterval(() => {
    minReclaimable = Math.min(minReclaimable, hostMemory().reclaimableMiB);
  }, 250);
  const baseline = await sampleProcessTree({ rootPid: process.pid });
  const sampler = new TreeSampler(process.pid, 200);
  sampler.start();
  const startedAt = Date.now();
  const executions = await Promise.all(
    Array.from({ length: TIER }, (_, index) =>
      oneExecution({
        index,
        rep,
        open: async (profile) => {
          const launchStarted = performance.now();
          const local = await startLocalChromium();
          const launchMs = performance.now() - launchStarted;
          const browser: Browser = local.browser;
          const context: BrowserContext = await browser.newContext(contextOptionsFor(profile));
          const page = await context.newPage();
          return {
            page,
            launchMs,
            close: async () => {
              await context.close();
              await local.stop();
            },
          };
        },
      }),
    ),
  );
  const wallMs = Date.now() - startedAt;
  const samples = await sampler.stop();
  clearInterval(hostSampler);
  const telemetry = summarizeSamples({ baseline, samples, wallMs });
  const hostAfter = await hostSnapshot();
  const leftover = await browserChildren();
  if (leftover.length > 0) {
    throw new Error(`separate arm rep ${rep}: ${leftover.length} browser process(es) survived close`);
  }
  return {
    arm: "separate",
    rep,
    wallMs,
    executions,
    peakRssMiB: telemetry.peakRssSumMiB === null ? null : round(telemetry.peakRssSumMiB),
    meanCpuPercent: telemetry.meanCpuPercent === null ? null : round(telemetry.meanCpuPercent),
    peakIntervalCpuPercent: telemetry.peakIntervalCpuPercent === null ? null : round(telemetry.peakIntervalCpuPercent),
    engineBrowsersStarted: TIER,
    peakContexts: TIER,
    peakPages: TIER,
    contextCount: TIER,
    pageCount: TIER,
    hostBefore,
    hostAfter,
    minReclaimableMiB: round(minReclaimable),
    leftoverBrowserProcesses: leftover.length,
  };
}

function aggregate({ runs, arm }: { runs: ArmRun[]; arm: ArmRun["arm"] }): Record<string, unknown> {
  const selected = runs.filter((entry) => entry.arm === arm);
  const totals = selected.flatMap((entry) => entry.executions.flatMap((execution) => (execution.workload.ok ? [execution.workload.timings.totalMs] : [])));
  const launches = selected.flatMap((entry) => entry.executions.flatMap((execution) => (execution.launchMs === null ? [] : [execution.launchMs])));
  return {
    arm,
    reps: selected.length,
    wallMs: summarize(selected.map((entry) => entry.wallMs)),
    executionP50Ms: summarize(selected.map((entry) => summarize(entry.executions.flatMap((execution) => (execution.workload.ok ? [execution.workload.timings.totalMs] : []))).median)),
    executions: summarize(totals),
    launches: launches.length === 0 ? null : summarize(launches),
    peakRssMiB: summarize(selected.flatMap((entry) => (entry.peakRssMiB === null ? [] : [entry.peakRssMiB]))),
    meanCpuPercent: summarize(selected.flatMap((entry) => (entry.meanCpuPercent === null ? [] : [entry.meanCpuPercent]))),
    peakIntervalCpuPercent: summarize(selected.flatMap((entry) => (entry.peakIntervalCpuPercent === null ? [] : [entry.peakIntervalCpuPercent]))),
    engineBrowsersStarted: selected.map((entry) => entry.engineBrowsersStarted),
    peakContexts: selected.map((entry) => entry.peakContexts),
    peakPages: selected.map((entry) => entry.peakPages),
    minReclaimableMiB: summarize(selected.map((entry) => entry.minReclaimableMiB)),
    failures: selected.flatMap((entry) => entry.executions.filter((execution) => !execution.workload.ok).map((execution) => execution.workload.ok ? "" : execution.workload.error)),
    throughputPerSecond: selected.map((entry) => round(TIER / (entry.wallMs / 1000))),
  };
}

async function main(): Promise<void> {
  const digests: Record<string, string> = {};
  for (const path of SUBJECT_PATHS) {
    digests[path] = digestOfTree({ paths: [path] });
  }
  const hostAtStart = await hostSnapshot();
  const runs: ArmRun[] = [];
  for (let rep = 1; rep <= REPS; rep += 1) {
    runs.push(await measureShared({ rep }));
    await sleep({ ms: 300 });
    runs.push(await measureSeparate({ rep }));
    await sleep({ ms: 300 });
  }
  assertSubjectStable({ expected: digests });
  const hostAtEnd = await hostSnapshot();
  const payload = {
    summary: {
      startedAt: nowIso(),
      endedAt: nowIso(),
      tier: TIER,
      reps: REPS,
      profileMix: PROFILE_IDS,
      hostAtStart,
      hostAtEnd,
      shared: aggregate({ runs, arm: "shared" }),
      separate: aggregate({ runs, arm: "separate" }),
      leftovers: runs.map((entry) => ({ arm: entry.arm, rep: entry.rep, leftover: entry.leftoverBrowserProcesses })),
      load: runs.map((entry) => ({ arm: entry.arm, rep: entry.rep, before: round(entry.hostBefore.loadAverage[0]), after: round(entry.hostAfter.loadAverage[0]) })),
    },
    runs,
  };
  const path = writeJson({ name: `topology-${new Date().toISOString().replaceAll(":", "-")}.json`, value: payload });
  console.log(JSON.stringify({ path, summary: payload.summary }, null, 2));
}

process.on("unhandledRejection", (reason) => {
  console.error("unhandled rejection:", reason);
  process.exitCode = 1;
});

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
