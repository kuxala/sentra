import { pathToFileURL } from "node:url";
import type { RunMetrics } from "@sentra/contracts";
import { headlineOf, walkthroughsOf } from "./report-config";
import type { ReportDevice } from "./report-config";
import type { ConfirmedBug, RunSummary } from "./summary";

const MAX_BUGS = 10;
const MAX_MANUAL = 5;

const DEVICE_LABEL: Record<ReportDevice, string> = { desktop: "Desktop", mobile: "Mobile" };

export interface RunSummaryTextParams {
  summary: RunSummary;
  metrics: RunMetrics;
  reportPath: string | null;
}

function bugVerdict({ summary, bug }: { summary: RunSummary; bug: ConfirmedBug }): string {
  if (summary.verifiedBugIds.includes(bug.bugId)) {
    return "fix verified";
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

export function reportFileUrl({ reportPath }: { reportPath: string }): string {
  return pathToFileURL(reportPath).href;
}

export function buildRunSummaryText({ summary, metrics, reportPath }: RunSummaryTextParams): string {
  const headline = headlineOf({ summary, metrics });
  const lines: string[] = [headline.verdict];
  lines.push([`${headline.passed}/${headline.total} passed`, headline.elapsed, headline.tokens === null ? null : `${headline.tokens} tokens`].filter((part) => part !== null).join(" · "));
  const devices = headline.devices.map((entry) => `${DEVICE_LABEL[entry.device]} ${entry.passed}/${entry.total}`);
  if (headline.testErrors > 0) {
    devices.push(`${headline.testErrors} test error${headline.testErrors === 1 ? "" : "s"}`);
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
