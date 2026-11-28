/**
 * Bounded concurrency ramp on the shared-browser pool: 1, 2, 4 then (post-hoc extension) 8.
 *
 * Every tier uses the runner's own BrowserPool admission, the frozen built-in profile mix and one
 * disposable fixture instance per execution. Tier verdicts are produced by the runner's
 * `evaluateTier` with this study's declared budgets, and the next tier is gated by the runner's
 * `admitNextTier` projection, so the recorded reason is the product's own rule, not a private one.
 */
import type { Page } from "playwright";
import type { CapacityBudgets, TierMeasurement } from "@sentra/contracts";
import { BrowserPool } from "../../../../apps/runner/src/browser/pool";
import { getBuiltInProfile } from "../../../../apps/runner/src/browser/profiles";
import { admitNextTier, evaluateTier } from "../../../../apps/runner/src/run/capacity";
import { readSwapUsedMiB, sampleProcessTree, summarizeSamples, TreeSampler } from "../../../../apps/runner/src/run/telemetry";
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
  startFixture,
  SUBJECT_PATHS,
  summarize,
  writeJson,
} from "./lib";
import type { HostSnapshot, WorkloadResult } from "./lib";

const REPS = 3;
const TIERS = [1, 2, 4, 8];
const POST_HOC_TIER = 8;
const PROFILE_IDS = ["desktop-baseline", "mobile-layout", "slow-connection", "service-failure", "impatient-user"];

/** Declared operations budgets (see plan.md section 2). 3072 MiB is the ops ceiling, not the 6144 MiB placeholder. */
const BUDGETS: CapacityBudgets = {
  maxPeakRssSumMiB: 3072,
  maxMeanCpuPercent: 400,
  stageDeadlineMs: 120_000,
  actionTimeoutMs: 10_000,
  maxSwapGrowthMiB: 256,
  admissionRssHeadroom: 0.9,
};

interface TierExecution {
  index: number;
  profileId: string;
  totalMs: number | null;
  ok: boolean;
  error: string | null;
}

interface TierRun {
  tier: number;
  rep: number;
  wallMs: number;
  executions: TierExecution[];
  measurement: TierMeasurement;
  verdict: { status: "validated" } | { status: "failed"; reason: string };
  hostBefore: HostSnapshot;
  hostAfter: HostSnapshot;
  minReclaimableMiB: number;
  leftoverBrowserProcesses: number;
}

async function measureTier({ tier, rep }: { tier: number; rep: number }): Promise<TierRun> {
  const profiles = Array.from({ length: tier }, (_, index) => {
    const id = PROFILE_IDS[index % PROFILE_IDS.length] ?? "desktop-baseline";
    const profile = getBuiltInProfile(id);
    if (profile === undefined) {
      throw new Error(`missing built-in profile ${id}`);
    }
    return profile;
  });
  const hostBefore = await hostSnapshot();
  let minReclaimable = Number.POSITIVE_INFINITY;
  const hostSampler = setInterval(() => {
    minReclaimable = Math.min(minReclaimable, hostMemory().reclaimableMiB);
  }, 250);
  const pool = new BrowserPool();
  pool.setSlotLimit(tier);
  pool.resetPeaks();
  const swapBefore = await readSwapUsedMiB();
  const baseline = await sampleProcessTree({ rootPid: process.pid });
  const sampler = new TreeSampler(process.pid, 200);
  sampler.start();
  const startedAt = Date.now();
  const results = await Promise.all(
    profiles.map(async (profile, index): Promise<{ execution: TierExecution; workload: WorkloadResult }> => {
      const fixture = await startFixture({ seed: `ramp-${tier}-${rep}-${index}` });
      const pooled = await pool.openContext({ profile, attemptId: `ramp-${tier}-${rep}-${index}` });
      pool.pageOpened();
      const page: Page = await pooled.context.newPage();
      page.once("close", () => pool.pageClosed());
      const workload = await runWorkload({ page, baseUrl: fixture.baseUrl });
      const counters = await fetch(new URL("__state", fixture.baseUrl), { signal: AbortSignal.timeout(2_000) })
        .then((response) => response.json() as Promise<{ counters: { ordersCreated: number } }>)
        .then((body) => body.counters.ordersCreated)
        .catch(() => -1);
      await page.close().catch(() => undefined);
      await pooled.close();
      await fixture.stop();
      const assertionFailure = workload.ok && counters !== 1 ? `fixture saw ${counters} order(s)` : null;
      return {
        execution: {
          index,
          profileId: profile.id,
          totalMs: workload.timings === null ? null : round(workload.timings.totalMs),
          ok: workload.ok && assertionFailure === null,
          error: workload.ok ? assertionFailure : workload.error,
        },
        workload,
      };
    }),
  );
  const wallMs = Date.now() - startedAt;
  const samples = await sampler.stop();
  const stats = pool.stats();
  await pool.shutdown();
  clearInterval(hostSampler);
  const swapAfter = await readSwapUsedMiB();
  const telemetry = summarizeSamples({ baseline, samples, wallMs });
  const hostAfter = await hostSnapshot();
  const leftover = await browserChildren();
  if (leftover.length > 0) {
    throw new Error(`tier ${tier} rep ${rep}: ${leftover.length} browser process(es) survived`);
  }
  if (stats.openContexts !== 0) {
    throw new Error(`tier ${tier} rep ${rep}: ${stats.openContexts} context(s) still open`);
  }

  const executions = results.map((entry) => entry.execution);
  const totals = executions.flatMap((execution) => (execution.totalMs === null ? [] : [execution.totalMs]));
  const passed = executions.filter((execution) => execution.ok).length;
  const measurement: TierMeasurement = {
    mix: [...new Set(profiles.map((profile) => profile.id))],
    wallMs,
    executions: tier,
    passed,
    failed: tier - passed,
    timeouts: executions.filter((execution) => (execution.error ?? "").includes("Timeout")).length,
    peakProcesses: telemetry.peakBrowserProcesses,
    peakContexts: stats.peakContexts,
    peakPages: stats.peakPages,
    idleRssMiB: round(baseline.rssMiB),
    peakRssSumMiB: telemetry.peakRssSumMiB === null ? null : round(telemetry.peakRssSumMiB),
    cpuSecondsTotal: telemetry.cpuSecondsTotal === null ? null : round(telemetry.cpuSecondsTotal),
    meanCpuPercent: telemetry.meanCpuPercent === null ? null : round(telemetry.meanCpuPercent),
    peakIntervalCpuPercent: telemetry.peakIntervalCpuPercent === null ? null : round(telemetry.peakIntervalCpuPercent),
    execMsP50: median(totals),
    execMsMax: Math.max(...totals),
    throughputPerSecond: round(passed / Math.max(wallMs / 1000, 0.001)),
    swapUsedMiBBefore: swapBefore,
    swapUsedMiBAfter: swapAfter,
    sampleCount: telemetry.sampleCount,
  };
  const verdict = evaluateTier({ measured: measurement, slots: tier, budgets: BUDGETS });
  return {
    tier,
    rep,
    wallMs,
    executions,
    measurement,
    verdict,
    hostBefore,
    hostAfter,
    minReclaimableMiB: round(minReclaimable),
    leftoverBrowserProcesses: leftover.length,
  };
}

async function main(): Promise<void> {
  const digests: Record<string, string> = {};
  for (const path of SUBJECT_PATHS) {
    digests[path] = digestOfTree({ paths: [path] });
  }
  const hostAtStart = await hostSnapshot();
  const runs: TierRun[] = [];
  const tierOutcomes: Array<{ tier: number; status: "validated" | "failed" | "untested" | "skipped"; reason: string | null; postHoc: boolean }> = [];
  let stopped = false;
  let stopReason: string | null = null;

  for (const tier of TIERS) {
    if (stopped) {
      tierOutcomes.push({ tier, status: "untested", reason: stopReason, postHoc: tier === POST_HOC_TIER });
      continue;
    }
    for (let rep = 1; rep <= REPS; rep += 1) {
      const run = await measureTier({ tier, rep });
      runs.push(run);
      await sleep({ ms: 250 });
    }
    const tierRuns = runs.filter((run) => run.tier === tier);
    const failures = tierRuns.flatMap((run) => run.executions.filter((execution) => !execution.ok));
    const anyFailedVerdict = tierRuns.find((run) => run.verdict.status === "failed");
    if (failures.length > 0 || anyFailedVerdict !== undefined) {
      stopped = true;
      stopReason =
        anyFailedVerdict !== undefined && anyFailedVerdict.verdict.status === "failed"
          ? anyFailedVerdict.verdict.reason
          : `execution failed: ${failures[0]?.error ?? "unknown"}`;
      tierOutcomes.push({ tier, status: "failed", reason: stopReason, postHoc: tier === POST_HOC_TIER });
      continue;
    }
    const validated = tierRuns.map((run) => ({ slots: tier, measured: run.measurement }));
    const nextTier = TIERS[TIERS.indexOf(tier) + 1];
    const admission =
      nextTier === undefined
        ? { admit: false as const, reason: "study ceiling reached" }
        : admitNextTier({ validated, nextSlots: nextTier, budgets: BUDGETS });
    tierOutcomes.push({ tier, status: "validated", reason: null, postHoc: tier === POST_HOC_TIER });
    if (!admission.admit) {
      stopped = true;
      stopReason = admission.reason;
    }
  }

  assertSubjectStable({ expected: digests });
  const hostAtEnd = await hostSnapshot();

  const summary = {
    startedAt: nowIso(),
    endedAt: nowIso(),
    repsPerTier: REPS,
    tiers: TIERS,
    postHocTier: POST_HOC_TIER,
    budgets: BUDGETS,
    profileMix: PROFILE_IDS,
    hostAtStart,
    hostAtEnd,
    tierOutcomes,
    perTier: TIERS.map((tier) => {
      const selected = runs.filter((run) => run.tier === tier);
      return {
        tier,
        runs: selected.length,
        wallMs: summarize(selected.map((run) => run.wallMs)),
        executionP50Ms: summarize(selected.map((run) => run.measurement.execMsP50)),
        executionMaxMs: summarize(selected.map((run) => run.measurement.execMsMax)),
        throughputPerSecond: summarize(selected.map((run) => run.measurement.throughputPerSecond)),
        peakRssMiB: summarize(selected.flatMap((run) => (run.measurement.peakRssSumMiB === null ? [] : [run.measurement.peakRssSumMiB]))),
        idleRssMiB: summarize(selected.map((run) => run.measurement.idleRssMiB ?? 0)),
        meanCpuPercent: summarize(selected.flatMap((run) => (run.measurement.meanCpuPercent === null ? [] : [run.measurement.meanCpuPercent]))),
        peakIntervalCpuPercent: summarize(selected.flatMap((run) => (run.measurement.peakIntervalCpuPercent === null ? [] : [run.measurement.peakIntervalCpuPercent]))),
        browserProcesses: selected.map((run) => run.measurement.peakProcesses),
        peakContexts: selected.map((run) => run.measurement.peakContexts),
        peakPages: selected.map((run) => run.measurement.peakPages),
        sampleCounts: selected.map((run) => run.measurement.sampleCount),
        swapGrowthMiB: selected.map((run) => round((run.measurement.swapUsedMiBAfter ?? 0) - (run.measurement.swapUsedMiBBefore ?? 0))),
        minReclaimableMiB: summarize(selected.map((run) => run.minReclaimableMiB)),
        failures: selected.flatMap((run) => run.executions.filter((execution) => !execution.ok)),
        verdicts: selected.map((run) => run.verdict),
      };
    }),
    load: runs.map((run) => ({ tier: run.tier, rep: run.rep, before: round(run.hostBefore.loadAverage[0]), after: round(run.hostAfter.loadAverage[0]) })),
  };
  const path = writeJson({ name: `ramp-${new Date().toISOString().replaceAll(":", "-")}.json`, value: { summary, runs } });
  console.log(JSON.stringify({ path, summary }, null, 2));
}

process.on("unhandledRejection", (reason) => {
  console.error("unhandled rejection:", reason);
  process.exitCode = 1;
});

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
