/**
 * Phase breakdown at one active execution: browser launch, context creation, navigation,
 * interactions, screenshot capture, context close, browser close, fixture start/stop.
 *
 * The measured subject is the runner's own launch helper and profile-derived context options.
 */
import { chromium } from "playwright";
import type { Browser, BrowserContext } from "playwright";
import { contextOptionsFor } from "../../../../apps/runner/src/browser/pool";
import { startLocalChromium } from "../../../../apps/runner/src/browser/local-browser";
import { getBuiltInProfile } from "../../../../apps/runner/src/browser/profiles";
import { TreeSampler } from "../../../../apps/runner/src/run/telemetry";
import { summarizeSamples, sampleProcessTree } from "../../../../apps/runner/src/run/telemetry";
import {
  assertSubjectStable,
  browserChildren,
  digestOfTree,
  hostMemory,
  hostSnapshot,
  median,
  nowIso,
  round,
  runWorkload,
  sleep,
  spawnLatencyMs,
  startFixture,
  SUBJECT_PATHS,
  summarize,
  writeJson,
} from "./lib";
import type { HostSnapshot, StatSummary, WorkloadResult } from "./lib";

const REPS = 5;
const PROFILE_ID = "desktop-baseline";

interface BrowserPhase {
  launchMs: number;
  closeMs: number;
  version: string;
}

interface ExecutionPhase {
  rep: number;
  fixtureStartMs: number;
  fixtureStopMs: number;
  launchMs: number;
  contextCreateMs: number;
  workload: WorkloadResult;
  contextCloseMs: number;
  browserCloseMs: number;
  rssMiB: { idle: number; context: number; afterWorkload: number; afterClose: number };
  peakRssMiB: number | null;
  meanCpuPercent: number | null;
  peakIntervalCpuPercent: number | null;
  hostBefore: HostSnapshot;
  hostAfter: HostSnapshot;
  hostMemoryDuringMin: number;
  spawnBefore: StatSummary;
  spawnAfter: StatSummary;
  browserProcesses: Array<{ pid: number; command: string }>;
}

async function measureColdStart({ rep, discarded }: { rep: number; discarded: boolean }): Promise<BrowserPhase> {
  const started = performance.now();
  const local = await startLocalChromium();
  const launchMs = performance.now() - started;
  const version = local.browserVersion;
  const closeStarted = performance.now();
  await local.stop();
  const closeMs = performance.now() - closeStarted;
  const children = await browserChildren();
  if (children.length > 0) {
    throw new Error(`cold-start rep ${rep}: ${children.length} browser process(es) survived close`);
  }
  return { launchMs: round(launchMs), closeMs: round(closeMs), version };
}

async function measureExecution({ rep, discarded }: { rep: number; discarded: boolean }): Promise<ExecutionPhase> {
  const profile = getBuiltInProfile(PROFILE_ID);
  if (profile === undefined) {
    throw new Error(`missing built-in profile ${PROFILE_ID}`);
  }
  const hostBefore = await hostSnapshot();
  const spawnBefore = summarize(await spawnLatencyMs({ samples: 8 }));

  let minReclaimable = Number.POSITIVE_INFINITY;
  const hostSampler = setInterval(() => {
    const memory = hostMemory();
    minReclaimable = Math.min(minReclaimable, memory.reclaimableMiB);
  }, 250);

  const fixtureStarted = performance.now();
  const fixture = await startFixture({ seed: `phases-${rep}` });
  const fixtureStartMs = performance.now() - fixtureStarted;

  const baseline = await sampleProcessTree({ rootPid: process.pid });
  const sampler = new TreeSampler(process.pid, 200);
  sampler.start();
  const runStarted = Date.now();

  const launchStarted = performance.now();
  const local = await startLocalChromium();
  const launchMs = performance.now() - launchStarted;
  const browser: Browser = local.browser;

  const contextStarted = performance.now();
  const context: BrowserContext = await browser.newContext(contextOptionsFor(profile));
  const page = await context.newPage();
  const contextCreateMs = performance.now() - contextStarted;

  const afterContext = await sampleProcessTree({ rootPid: process.pid });
  const workload = await runWorkload({ page, baseUrl: fixture.baseUrl });
  const afterWorkload = await sampleProcessTree({ rootPid: process.pid });

  const contextCloseStarted = performance.now();
  await context.close();
  const contextCloseMs = performance.now() - contextCloseStarted;

  const browserCloseStarted = performance.now();
  await local.stop();
  const browserCloseMs = performance.now() - browserCloseStarted;

  const samples = await sampler.stop();
  const wallMs = Date.now() - runStarted;
  const fixtureStop = await fixture.stop();
  clearInterval(hostSampler);
  // One quiet sample after the tree is empty (harness + leftovers only).
  const afterClose = await sampleProcessTree({ rootPid: process.pid });
  const telemetry = summarizeSamples({ baseline, samples, wallMs });
  const hostAfter = await hostSnapshot();
  const spawnAfter = summarize(await spawnLatencyMs({ samples: 8 }));
  const leftoverBrowsers = await browserChildren();

  if (leftoverBrowsers.length > 0) {
    throw new Error(`execution rep ${rep}: ${leftoverBrowsers.length} browser process(es) survived close`);
  }

  const record: ExecutionPhase = {
    rep,
    fixtureStartMs: round(fixtureStartMs),
    fixtureStopMs: round(fixtureStop.ms),
    launchMs: round(launchMs),
    contextCreateMs: round(contextCreateMs),
    workload,
    contextCloseMs: round(contextCloseMs),
    browserCloseMs: round(browserCloseMs),
    rssMiB: {
      idle: round(baseline.rssMiB),
      context: round(afterContext.rssMiB),
      afterWorkload: round(afterWorkload.rssMiB),
      afterClose: round(afterClose.rssMiB),
    },
    peakRssMiB: telemetry.peakRssSumMiB === null ? null : round(telemetry.peakRssSumMiB),
    meanCpuPercent: telemetry.meanCpuPercent === null ? null : round(telemetry.meanCpuPercent),
    peakIntervalCpuPercent: telemetry.peakIntervalCpuPercent === null ? null : round(telemetry.peakIntervalCpuPercent),
    hostBefore,
    hostAfter,
    hostMemoryDuringMin: round(minReclaimable),
    spawnBefore,
    spawnAfter,
    browserProcesses: leftoverBrowsers,
  };
  if (discarded) {
    // Recorded but never aggregated.
  }
  return record;
}

async function main(): Promise<void> {
  const digests: Record<string, string> = {};
  for (const path of SUBJECT_PATHS) {
    digests[path] = digestOfTree({ paths: [path] });
  }
  const startedAt = nowIso();
  const hostAtStart = await hostSnapshot();

  // Warm-up (discarded) then the declared repetitions.
  await measureColdStart({ rep: 0, discarded: true });
  await measureExecution({ rep: 0, discarded: true });

  const cold: BrowserPhase[] = [];
  for (let rep = 1; rep <= REPS; rep += 1) {
    cold.push(await measureColdStart({ rep, discarded: false }));
  }
  const executions: ExecutionPhase[] = [];
  for (let rep = 1; rep <= REPS; rep += 1) {
    executions.push(await measureExecution({ rep, discarded: false }));
    await sleep({ ms: 250 });
  }

  assertSubjectStable({ expected: digests });
  const hostAtEnd = await hostSnapshot();

  const timings = executions.flatMap((entry) => (entry.workload.ok ? [entry.workload.timings] : []));
  const summary = {
    startedAt,
    endedAt: nowIso(),
    reps: REPS,
    profile: { id: PROFILE_ID, revision: getBuiltInProfile(PROFILE_ID)?.revision ?? null, hash: getBuiltInProfile(PROFILE_ID)?.resolvedHash ?? null },
    chromiumVersion: cold[0]?.version ?? chromium.name(),
    hostAtStart,
    hostAtEnd,
    failures: executions.filter((entry) => !entry.workload.ok).map((entry) => entry.workload.ok ? "" : entry.workload.error),
    phasesMs: {
      browserLaunch: summarize(cold.map((entry) => entry.launchMs)),
      browserClose: summarize(cold.map((entry) => entry.closeMs)),
      fixtureStart: summarize(executions.map((entry) => entry.fixtureStartMs)),
      fixtureStop: summarize(executions.map((entry) => entry.fixtureStopMs)),
      contextCreate: summarize(executions.map((entry) => entry.contextCreateMs)),
      navigation: summarize(timings.map((timing) => timing.navigationMs)),
      interactions: summarize(timings.map((timing) => timing.interactionsMs)),
      screenshot: summarize(timings.map((timing) => timing.screenshotMs)),
      executionTotal: summarize(timings.map((timing) => timing.totalMs)),
      contextClose: summarize(executions.map((entry) => entry.contextCloseMs)),
      browserCloseWarm: summarize(executions.map((entry) => entry.browserCloseMs)),
    },
    resources: {
      peakRssMiB: summarize(executions.flatMap((entry) => (entry.peakRssMiB === null ? [] : [entry.peakRssMiB]))),
      rssAfterWorkloadMiB: summarize(executions.map((entry) => entry.rssMiB.afterWorkload)),
      rssAfterCloseMiB: summarize(executions.map((entry) => entry.rssMiB.afterClose)),
      meanCpuPercent: summarize(executions.flatMap((entry) => (entry.meanCpuPercent === null ? [] : [entry.meanCpuPercent]))),
      peakIntervalCpuPercent: summarize(executions.flatMap((entry) => (entry.peakIntervalCpuPercent === null ? [] : [entry.peakIntervalCpuPercent]))),
      minReclaimableMiB: summarize(executions.map((entry) => entry.hostMemoryDuringMin)),
      swapBeforeMiB: summarize(executions.flatMap((entry) => (entry.hostBefore.swapUsedMiB === null ? [] : [entry.hostBefore.swapUsedMiB]))),
      swapAfterMiB: summarize(executions.flatMap((entry) => (entry.hostAfter.swapUsedMiB === null ? [] : [entry.hostAfter.swapUsedMiB]))),
      spawnBeforeP95: summarize(executions.map((entry) => entry.spawnBefore.p95)),
      spawnAfterP95: summarize(executions.map((entry) => entry.spawnAfter.p95)),
    },
    drift: {
      loadAverageBefore: executions.map((entry) => round(entry.hostBefore.loadAverage[0])),
      loadAverageAfter: executions.map((entry) => round(entry.hostAfter.loadAverage[0])),
      developerChromeBefore: executions.map((entry) => entry.hostBefore.developerChromeProcesses),
      developerChromeAfter: executions.map((entry) => entry.hostAfter.developerChromeProcesses),
    },
    medians: {
      launchMs: median(cold.map((entry) => entry.launchMs)),
      executionTotalMs: median(timings.map((timing) => timing.totalMs)),
    },
  };

  const path = writeJson({ name: `phases-${new Date().toISOString().replaceAll(":", "-")}.json`, value: { summary, cold, executions } });
  console.log(JSON.stringify({ path, summary }, null, 2));
}

let unhandled = 0;
process.on("unhandledRejection", (reason) => {
  unhandled += 1;
  console.error("unhandled rejection:", reason);
});

main()
  .then(() => {
    if (unhandled > 0) {
      console.error(`${unhandled} unhandled rejection(s) during the run`);
      process.exitCode = 1;
    }
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack : String(error));
    process.exitCode = 1;
  });
