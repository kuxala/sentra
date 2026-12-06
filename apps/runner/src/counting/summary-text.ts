import { pathToFileURL } from "node:url";
import type { RunMetrics } from "@sentra/contracts";
import { appResultsOf, coverageText, diffCoverageOf } from "./app-results";
import { headlineOf, walkthroughsOf } from "./report-config";
import type { ReportDevice } from "./report-config";
import type { ConfirmedBug, KnownTriageResult, RunSummary } from "./summary";
import { verifiedLabel } from "./tables";

const MAX_BUGS = 10;
const MAX_MANUAL = 5;

const DEVICE_LABEL: Record<ReportDevice, string> = { desktop: "Desktop", mobile: "Mobile" };

export interface RunSummaryTextParams {
  summary: RunSummary;
  metrics: RunMetrics;
  reportPath: string | null;
}

function knownByBug({ summary }: { summary: RunSummary }): Map<string, KnownTriageResult[]> {
  const grouped = new Map<string, KnownTriageResult[]>();
  for (const result of summary.known) {
    const key = `${result.knownBug.runId}/${result.knownBug.bugId}`;
    grouped.set(key, [...(grouped.get(key) ?? []), result]);
  }
  return new Map([...grouped].map(([key, results]) => [key.split("/")[1] ?? key, results]));
}

function bugVerdict({ summary, bug }: { summary: RunSummary; bug: ConfirmedBug }): string {
  if (summary.verifiedBugIds.includes(bug.bugId)) {
    const view = summary.verifyByBug.get(bug.bugId);
    return view?.kind === "result" ? `fix ${verifiedLabel({ result: view.result }).toLowerCase()}` : "fix verified";
  }
  if (summary.verifyByBug.get(bug.bugId)?.kind === "result") {
    return "fix unverified";
  }
  const fix = summary.fixByBug.get(bug.bugId);
  return fix === undefined ? "open" : `open (${fix.kind})`;
}

function shortReason({ text }: { text: string | null }): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > 90 ? `${flat.slice(0, 87)}...` : flat;
}

function formatDuration({ ms }: { ms: number }): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (ms < 10_000) {
    return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
  }
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
}

/** One compact line of wall time per phase, in phase order; repeated spans of a phase are summed, open spans left out. */
function phaseTimesLine({ metrics }: { metrics: RunMetrics }): string | null {
  const totals = new Map<string, number>();
  for (const span of metrics.timings?.phases ?? []) {
    if (span.durationMs !== null) {
      totals.set(span.phase, (totals.get(span.phase) ?? 0) + span.durationMs);
    }
  }
  if (totals.size === 0) {
    return null;
  }
  const stackMs = metrics.timings?.stackWaitMs ?? 0;
  const mappingMs = totals.get("mapping");
  const prewarm = metrics.timings?.prewarm;
  if (mappingMs !== undefined) {
    totals.set("mapping", Math.max(0, mappingMs - stackMs - (prewarm?.wallMs ?? 0)));
  }
  const llmMs = (metrics.timings?.agentsByRole ?? []).filter((entry) => entry.role !== "orchestrator").reduce((sum, entry) => sum + entry.totalDurationMs, 0);
  const wallMs = [...totals.values()].reduce((sum, ms) => sum + ms, 0) + (prewarm?.wallMs ?? 0);
  const parts = [...totals].flatMap(([phase, ms]) => {
    const part = `${phase} ${formatDuration({ ms })}`;
    return phase === "testing" && prewarm !== undefined ? [`login ${formatDuration({ ms: prewarm.loginMs })}`, `warm-up ${formatDuration({ ms: prewarm.warmupMs })}`, part] : [part];
  });
  const stack = stackMs > 0 ? `stack ${formatDuration({ ms: stackMs })} (excluded) · ` : "";
  return `Phases: ${stack}${parts.join(" · ")} · total ${formatDuration({ ms: wallMs })} · LLM ${formatDuration({ ms: llmMs })}`;
}

export function reportFileUrl({ reportPath }: { reportPath: string }): string {
  return pathToFileURL(reportPath).href;
}

export function buildRunSummaryText({ summary, metrics, reportPath }: RunSummaryTextParams): string {
  const headline = headlineOf({ summary, metrics });
  const lines: string[] = [headline.verdict];
  lines.push([`${headline.passed}/${headline.total} passed`, headline.elapsed, headline.tokens === null ? null : `${headline.tokens} tokens`].filter((part) => part !== null).join(" · "));
  const phases = phaseTimesLine({ metrics });
  const coverage = diffCoverageOf({ summary });
  const coveragePart = coverage === null ? null : `coverage ${coverageText({ coverage })}`;
  if (phases !== null || coveragePart !== null) {
    lines.push([phases, coveragePart].filter((part) => part !== null).join(" · "));
  }
  const appResults = appResultsOf({ summary });
  if (appResults.length > 0) {
    lines.push(appResults.map((result) => `${result.app} ${result.passed}/${result.total}`).join(" · "));
  }
  const devices = headline.devices.map((entry) => `${DEVICE_LABEL[entry.device]} ${entry.passed}/${entry.total}`);
  if (headline.testErrors > 0) {
    devices.push(`${headline.testErrors} test error${headline.testErrors === 1 ? "" : "s"}`);
  }
  if (headline.layoutFlags > 0) {
    devices.push(`${headline.layoutFlags} layout flag${headline.layoutFlags === 1 ? "" : "s"} judged intentional`);
  }
  if (headline.manual > 0) {
    devices.push(`Manual ${headline.manual} ⚠ not tested`);
  }
  if (devices.length > 0) {
    lines.push(devices.join(" · "));
  }
  for (const bug of summary.confirmed.slice(0, MAX_BUGS)) {
    lines.push(`${bug.severity ?? "unrated"} · ${bug.title} · ${bugVerdict({ summary, bug })}`);
  }
  for (const [bugId, results] of knownByBug({ summary })) {
    lines.push(`known bug, still present · ${bugId} (run ${results[0]?.knownBug.runId ?? "?"}) · ${results.map((result) => result.executionKey).join(", ")}`);
  }
  if (summary.confirmed.length > MAX_BUGS) {
    lines.push(`+${summary.confirmed.length - MAX_BUGS} more`);
  }
  const manualSteps = (walkthroughsOf({ summary })?.docs ?? []).flatMap((doc) => doc.steps).filter((step) => step.compiled === "manual");
  for (const step of manualSteps.slice(0, MAX_MANUAL)) {
    lines.push(`⚠ ${step.title}: ${shortReason({ text: step.manualReason ?? step.skipReason })}`);
  }
  if (manualSteps.length > MAX_MANUAL) {
    lines.push(`+${manualSteps.length - MAX_MANUAL} more not tested`);
  }
  lines.push(reportPath === null ? "Report: not built yet (run `sr report`)" : `Report: ${reportFileUrl({ reportPath })}`);
  return lines.join("\n");
}
