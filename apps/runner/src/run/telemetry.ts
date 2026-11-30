import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import { promisify } from "node:util";
import { descendantsOf, readProcessTable } from "./process-identity";
import type { ProcessRow } from "./process-identity";

const execFileAsync = promisify(execFile);
const KIB_PER_MIB = 1024;
const BROWSER_COMMAND = /headless_shell|chrom/i;

/** One look at the runner's process tree (the runner itself plus every descendant: browsers, fixtures). */
export interface TreeSample {
  atMs: number;
  rssMiB: number;
  /** Browser-family processes only; fixture servers and the runner are not counted here. */
  browserProcessCount: number;
  /** Cumulative CPU seconds per PID. */
  cpuByPid: Map<number, number>;
}

export interface SampleFromRowsParams {
  rows: ProcessRow[];
  rootPid: number;
  atMs: number;
  excludeSubtreeRoots?: readonly number[];
}

export function sampleFromRows({ rows, rootPid, atMs, excludeSubtreeRoots = [] }: SampleFromRowsParams): TreeSample {
  const root = rows.find((row) => row.pid === rootPid);
  const excluded = new Set(excludeSubtreeRoots.flatMap((pid) => [pid, ...descendantsOf({ rows, rootPid: pid }).map((row) => row.pid)]));
  const tree = [...(root === undefined ? [] : [root]), ...descendantsOf({ rows, rootPid })].filter((row) => !excluded.has(row.pid));
  return {
    atMs,
    rssMiB: tree.reduce((sum, row) => sum + row.rssKiB, 0) / KIB_PER_MIB,
    browserProcessCount: tree.filter((row) => row.pid !== rootPid && BROWSER_COMMAND.test(row.command)).length,
    cpuByPid: new Map(tree.map((row) => [row.pid, row.cpuSeconds])),
  };
}

export async function sampleProcessTree({ rootPid, excludeSubtreeRoots }: { rootPid: number; excludeSubtreeRoots?: readonly number[] }): Promise<TreeSample> {
  return sampleFromRows({ rows: await readProcessTable(), rootPid, atMs: Date.now(), excludeSubtreeRoots });
}

export interface TelemetrySummary {
  sampleCount: number;
  idleRssMiB: number | null;
  peakRssSumMiB: number | null;
  peakBrowserProcesses: number;
  cpuSecondsTotal: number | null;
  meanCpuPercent: number | null;
  peakIntervalCpuPercent: number | null;
}

/**
 * CPU seconds consumed in the window: for each PID, last cumulative value minus the value at the baseline
 * (zero for processes born inside the window). A process that exits loses at most its last interval.
 */
export function summarizeSamples({ baseline, samples, wallMs }: { baseline: TreeSample; samples: TreeSample[]; wallMs: number }): TelemetrySummary {
  if (samples.length === 0) {
    return {
      sampleCount: 0,
      idleRssMiB: baseline.rssMiB,
      peakRssSumMiB: null,
      peakBrowserProcesses: baseline.browserProcessCount,
      cpuSecondsTotal: null,
      meanCpuPercent: null,
      peakIntervalCpuPercent: null,
    };
  }
  const lastSeen = new Map<number, number>();
  const consumedAt = (sample: TreeSample): number => {
    for (const [pid, seconds] of sample.cpuByPid) {
      lastSeen.set(pid, seconds);
    }
    let total = 0;
    for (const [pid, seconds] of lastSeen) {
      total += Math.max(0, seconds - (baseline.cpuByPid.get(pid) ?? 0));
    }
    return total;
  };
  let previousTotal = 0;
  let previousAt = baseline.atMs;
  let peakInterval = 0;
  for (const sample of samples) {
    const total = consumedAt(sample);
    const intervalSeconds = (sample.atMs - previousAt) / 1000;
    if (intervalSeconds > 0) {
      peakInterval = Math.max(peakInterval, ((total - previousTotal) / intervalSeconds) * 100);
    }
    previousTotal = total;
    previousAt = sample.atMs;
  }
  const wallSeconds = Math.max(wallMs / 1000, 0.001);
  return {
    sampleCount: samples.length,
    idleRssMiB: baseline.rssMiB,
    peakRssSumMiB: Math.max(...samples.map((sample) => sample.rssMiB)),
    peakBrowserProcesses: Math.max(baseline.browserProcessCount, ...samples.map((sample) => sample.browserProcessCount)),
    cpuSecondsTotal: previousTotal,
    meanCpuPercent: (previousTotal / wallSeconds) * 100,
    peakIntervalCpuPercent: peakInterval,
  };
}

/** Samples the tree on an interval until stopped. Overlapping `ps` calls are skipped, not queued. */
export class TreeSampler {
  private readonly samples: TreeSample[] = [];
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private readonly rootPid: number,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    this.timer = setInterval(() => {
      if (this.busy) {
        return;
      }
      this.busy = true;
      sampleProcessTree({ rootPid: this.rootPid })
        .then((sample) => this.samples.push(sample))
        .catch(() => undefined)
        .finally(() => {
          this.busy = false;
        });
    }, this.intervalMs);
  }

  /** Takes one last sample so a short window still ends with fresh data. */
  async stop(): Promise<TreeSample[]> {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    try {
      this.samples.push(await sampleProcessTree({ rootPid: this.rootPid }));
    } catch {
      // keep what was sampled
    }
    return [...this.samples];
  }
}

/** Swap in use, MiB. Null where the platform exposes nothing readable (reported as unsupported telemetry). */
export async function readSwapUsedMiB(): Promise<number | null> {
  try {
    if (os.platform() === "darwin") {
      const { stdout } = await execFileAsync("sysctl", ["-n", "vm.swapusage"], { encoding: "utf8" });
      const match = /used = ([\d.]+)([MGK])/.exec(stdout);
      if (match === null) {
        return null;
      }
      const value = Number(match[1]);
      return match[2] === "G" ? value * 1024 : match[2] === "K" ? value / 1024 : value;
    }
    if (os.platform() === "linux") {
      const text = readFileSync("/proc/meminfo", "utf8");
      const total = /SwapTotal:\s+(\d+) kB/.exec(text);
      const free = /SwapFree:\s+(\d+) kB/.exec(text);
      return total === null || free === null ? null : (Number(total[1]) - Number(free[1])) / 1024;
    }
  } catch {
    return null;
  }
  return null;
}
