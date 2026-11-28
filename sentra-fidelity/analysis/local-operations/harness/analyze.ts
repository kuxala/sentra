/**
 * Turns the raw run files into the exact numbers quoted by report.md. Nothing here measures anything
 * new; it only aggregates recorded values so every figure in the report traces to a raw file.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { median, rawDir, round, summarize, writeJson } from "./lib";

interface RawFile {
  name: string;
  value: Record<string, unknown>;
}

function latest(prefix: string): RawFile {
  const names = readdirSync(rawDir)
    .filter((name) => name.startsWith(prefix) && name.endsWith(".json"))
    .sort();
  const name = names[names.length - 1];
  if (name === undefined) {
    throw new Error(`no raw file for ${prefix}`);
  }
  return { name, value: JSON.parse(readFileSync(join(rawDir, name), "utf8")) as Record<string, unknown> };
}

function pick<T>(value: unknown, key: string): T {
  return (value as Record<string, T>)[key] as T;
}

// ---- phases -----------------------------------------------------------------
const phasesRaw = latest("phases-");
const phasesSummary = pick<Record<string, unknown>>(phasesRaw.value, "summary");
const phasesMs = pick<Record<string, { median: number; p95: number; max: number; cv: number; n: number }>>(phasesSummary, "phasesMs");
const phasesResources = pick<Record<string, { median: number; p95: number; max: number }>>(phasesSummary, "resources");
const phaseExecutions = pick<Array<{ workload: { ok: boolean; timings?: { totalMs: number } }; rssMiB: Record<string, number> }>>(phasesRaw.value, "executions");
const executionTotals = phaseExecutions.flatMap((entry) => (entry.workload.ok && entry.workload.timings !== undefined ? [entry.workload.timings.totalMs] : []));

// ---- ramp -------------------------------------------------------------------
const rampRaw = latest("ramp-");
const rampSummary = pick<Record<string, unknown>>(rampRaw.value, "summary");
const rampRuns = pick<
  Array<{
    tier: number;
    wallMs: number;
    executions: Array<{ ok: boolean; totalMs: number | null }>;
    measurement: { peakRssSumMiB: number | null; meanCpuPercent: number | null; peakIntervalCpuPercent: number | null; throughputPerSecond: number; sampleCount: number; peakContexts: number; peakPages: number; peakProcesses: number };
    verdict: { status: string };
    minReclaimableMiB: number;
  }>
>(rampRaw.value, "runs");
const tiers = [...new Set(rampRuns.map((run) => run.tier))].sort((left, right) => left - right);
const rampByTier = tiers.map((tier) => {
  const runs = rampRuns.filter((run) => run.tier === tier);
  const perRunP50 = runs.map((run) => median(run.executions.flatMap((execution) => (execution.totalMs === null ? [] : [execution.totalMs]))));
  const allExecutions = runs.flatMap((run) => run.executions.flatMap((execution) => (execution.totalMs === null ? [] : [execution.totalMs])));
  return {
    tier,
    runs: runs.length,
    wallMsP50: median(runs.map((run) => run.wallMs)),
    executionP50Ms: { medianOfRunMedians: median(perRunP50), cv: summarize(perRunP50).cv },
    executionP95Ms: summarize(allExecutions).p95,
    executionMaxMs: Math.max(...allExecutions),
    peakRssMiBMax: Math.max(...runs.flatMap((run) => (run.measurement.peakRssSumMiB === null ? [] : [run.measurement.peakRssSumMiB]))),
    meanCpuPercentMax: Math.max(...runs.flatMap((run) => (run.measurement.meanCpuPercent === null ? [] : [run.measurement.meanCpuPercent]))),
    peakIntervalCpuPercentMax: Math.max(...runs.flatMap((run) => (run.measurement.peakIntervalCpuPercent === null ? [] : [run.measurement.peakIntervalCpuPercent]))),
    throughputP50: median(runs.map((run) => run.measurement.throughputPerSecond)),
    samples: runs.map((run) => run.measurement.sampleCount),
    peakContexts: runs.map((run) => run.measurement.peakContexts),
    peakPages: runs.map((run) => run.measurement.peakPages),
    browserProcesses: runs.map((run) => run.measurement.peakProcesses),
    minReclaimableMiB: Math.min(...runs.map((run) => run.minReclaimableMiB)),
    failures: runs.flatMap((run) => run.executions.filter((execution) => !execution.ok)).length,
    verdicts: runs.map((run) => run.verdict.status),
  };
});

// ---- topology ---------------------------------------------------------------
const topologyRaw = latest("topology-");
const topologySummary = pick<Record<string, unknown>>(topologyRaw.value, "summary");
function armSummary(arm: "shared" | "separate"): Record<string, unknown> {
  const armValue = pick<Record<string, unknown>>(topologySummary, arm);
  return {
    wallMs: pick<unknown>(armValue, "wallMs"),
    executionP50Ms: pick<unknown>(armValue, "executionP50Ms"),
    executions: pick<unknown>(armValue, "executions"),
    launches: pick<unknown>(armValue, "launches"),
    peakRssMiB: pick<unknown>(armValue, "peakRssMiB"),
    meanCpuPercent: pick<unknown>(armValue, "meanCpuPercent"),
    engines: pick<unknown>(armValue, "engineBrowsersStarted"),
    contexts: pick<unknown>(armValue, "peakContexts"),
    pages: pick<unknown>(armValue, "peakPages"),
    throughput: pick<unknown>(armValue, "throughputPerSecond"),
    failures: pick<unknown>(armValue, "failures"),
  };
}
const medianRssOf = (arm: "shared" | "separate"): number => {
  const armValue = pick<Record<string, unknown>>(topologySummary, arm);
  const rss = pick<Record<string, number>>(armValue, "peakRssMiB");
  return rss["median"] ?? 0;
};
const sharedRss = medianRssOf("shared");
const separateRss = medianRssOf("separate");

// ---- isolation --------------------------------------------------------------
const isolationRaw = latest("isolation-");
const isolationSummary = pick<Record<string, unknown>>(isolationRaw.value, "summary");
const isolationChecks = pick<Array<{ name: string; pass: boolean; observed: string; expected: string }>>(isolationSummary, "checks");
const numbersFrom = ({ text, pattern }: { text: string; pattern: RegExp }): number[] => [...text.matchAll(pattern)].flatMap((match) => (match[1] === undefined ? [] : [Number(match[1])]));
const pingObserved = isolationChecks.filter((check) => check.name.includes("transport shaping"));
const cpuObserved = isolationChecks.filter((check) => check.name.includes("CPU slowdown"));
const isolationNumbers = {
  checks: isolationChecks.length,
  failed: isolationChecks.filter((check) => !check.pass).length,
  slowPingMs: summarize(pingObserved.flatMap((check) => numbersFrom({ text: check.observed, pattern: /ping normal=[\d.]+ms slow=([\d.]+)ms/g }))),
  normalPingMs: summarize(pingObserved.flatMap((check) => numbersFrom({ text: check.observed, pattern: /ping normal=([\d.]+)ms/g }))),
  faultPingMs: summarize(pingObserved.flatMap((check) => numbersFrom({ text: check.observed, pattern: /slow=[\d.]+ms fault=([\d.]+)ms/g }))),
  slowPayloadMs: summarize(pingObserved.flatMap((check) => numbersFrom({ text: check.observed, pattern: /payload normal=[\d.]+ms \(\d+B\) slow=([\d.]+)ms/g }))),
  normalPayloadMs: summarize(pingObserved.flatMap((check) => numbersFrom({ text: check.observed, pattern: /payload normal=([\d.]+)ms/g }))),
  cpuRatios: cpuObserved.map((check) => {
    const [throttled, normal] = numbersFrom({ text: check.observed, pattern: /(?:throttled=|normal=)([\d.]+)ms/g });
    return throttled !== undefined && normal !== undefined && normal > 0 ? round(throttled / normal) : null;
  }),
};

// ---- recovery ---------------------------------------------------------------
const recoveryRaw = latest("recovery-");
const recoverySummary = pick<Record<string, unknown>>(recoveryRaw.value, "summary");
const recoveryChecks = pick<Array<{ scenario: string; name: string; pass: boolean; observed: string }>>(recoverySummary, "checks");
const recoveryNumbers = {
  checks: recoveryChecks.length,
  failed: recoveryChecks.filter((check) => !check.pass).length,
  closeAfterPageClosedMs: recoveryChecks.filter((check) => check.name.startsWith("close after an unexpected page close")).flatMap((check) => numbersFrom({ text: check.observed, pattern: /closeMs=([\d.]+)/g })),
  cancelCloseMs: recoveryChecks.filter((check) => check.name.startsWith("cancel during a pending request")).flatMap((check) => numbersFrom({ text: check.observed, pattern: /closeMs=([\d.]+)/g })),
};

// ---- daemon -----------------------------------------------------------------
const daemonRaw = latest("daemon-");
const daemonSummary = pick<Record<string, unknown>>(daemonRaw.value, "summary");
const daemonPhases = pick<Array<{ name: string; pass: boolean; observed: string }>>(daemonSummary, "phases");
const daemonCapacity = pick<{ validatedSlots?: number; effectiveSlots?: number; tiers?: Array<{ status: string; slots: number; measured?: { wallMs: number; peakRssSumMiB: number | null; meanCpuPercent: number | null; execMsP50: number } }> } | null>(daemonSummary, "capacity");
const daemonSteps = pick<Array<{ index: number; ms: number; screenshot: string; ok: boolean }>>(daemonSummary, "steps");

// ---- host -------------------------------------------------------------------
const phaseHost = pick<{ loadAverage: number[]; reclaimableMiB: number; swapUsedMiB: number | null; developerChromeProcesses: number }>(phasesSummary, "hostAtStart");
const phaseHostEnd = pick<{ loadAverage: number[]; reclaimableMiB: number; swapUsedMiB: number | null }>(phasesSummary, "hostAtEnd");

const payload = {
  generatedAt: new Date().toISOString(),
  sources: {
    phases: phasesRaw.name,
    ramp: rampRaw.name,
    topology: topologyRaw.name,
    isolation: isolationRaw.name,
    recovery: recoveryRaw.name,
    daemon: daemonRaw.name,
  },
  host: {
    atStudyStart: phaseHost,
    atPhasesEnd: phaseHostEnd,
  },
  phases: {
    mediansMs: Object.fromEntries(Object.entries(phasesMs).map(([key, value]) => [key, value.median])),
    p95Ms: Object.fromEntries(Object.entries(phasesMs).map(([key, value]) => [key, value.p95])),
    peakRssMiB: phasesResources["peakRssMiB"]?.median ?? null,
    meanCpuPercent: phasesResources["meanCpuPercent"]?.median ?? null,
    executionTotal: summarize(executionTotals),
    rssAfterCloseMiB: summarize(phaseExecutions.map((entry) => entry.rssMiB.afterClose ?? 0)),
  },
  ramp: { byTier: rampByTier, budgets: pick<unknown>(rampSummary, "budgets"), tierOutcomes: pick<unknown>(rampSummary, "tierOutcomes") },
  topology: {
    shared: armSummary("shared"),
    separate: armSummary("separate"),
    peakRssDeltaMiB: round(separateRss - sharedRss),
    peakRssDeltaPercent: round(((separateRss - sharedRss) / separateRss) * 100),
  },
  isolation: isolationNumbers,
  recovery: recoveryNumbers,
  daemon: {
    phases: daemonPhases,
    capacity: daemonCapacity,
    stepMs: summarize(daemonSteps.map((step) => step.ms)),
  },
};

const path = writeJson({ name: "measurements.json", value: payload });
console.log(JSON.stringify({ path, payload }, null, 2));
