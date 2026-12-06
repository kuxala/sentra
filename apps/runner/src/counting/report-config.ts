import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { NO_GIT_COMMIT } from "@sentra/contracts";
import type { Agent, BugNoteFrontmatter, PlanExecution, FindingStatus, RunMetrics, WalkthroughCompiled, WalkthroughRunDoc, WalkthroughRunFile } from "@sentra/contracts";
import { readTimings } from "../run/run-folder";
import { appResultsOf, coverageText, diffCoverageOf, executionAppsOf } from "./app-results";
import { AGENT_FOLDER, absoluteEvidencePath } from "./read-run";
import { PRIORITY_BY_SEVERITY, bugNoteFileName, serializeBugNote } from "./bug-notes";
import { createFsLinkSync } from "../instances/fs-paths";
import { countExecutions, coverageOf } from "./summary";
import type { ConfirmedBug, RunSummary } from "./summary";
import { healedSteps, healedPassedKeys, retiredText, tokensText, totalTokensOf, zeroRunText } from "./tables";
import type { HealedStepView } from "./tables";

/** `report.config.json` as the qa-run-report script reads it (fields from its example config). */
export interface ReportKpi {
  value: string;
  label: string;
}

export interface ReportDocConfig {
  id: string;
  name: string;
}

export interface ReportWalkthroughExecution {
  executionKey: string;
  status: FindingStatus;
  /** Absolute paths. */
  screenshots: string[];
}

export interface ReportWalkthroughStep {
  key: string;
  title: string;
  intent: string;
  do: string;
  expect: string;
  evidence: string;
  compiled: WalkthroughCompiled;
  skipReason: string | null;
  destructive: boolean;
  precondition: string | null;
  manual: boolean;
  manualReason: string | null;
  retiredReason: string | null;
  executions: ReportWalkthroughExecution[];
}

export interface ReportWalkthroughDoc {
  code: string;
  title: string;
  state: WalkthroughRunDoc["state"];
  unverified: string[];
  openQuestions: string[];
  steps: ReportWalkthroughStep[];
}

export interface ReportWalkthroughs {
  docs: ReportWalkthroughDoc[];
}

export type ReportDevice = "desktop" | "mobile";

export interface ReportDeviceCount {
  device: ReportDevice;
  passed: number;
  total: number;
}

export interface ReportTest {
  device: ReportDevice;
  label: string;
  testError: boolean;
  reason: string | null;
}

export interface ReportDetailRow {
  label: string;
  value: string;
}

/** Five-second header and the collapsed "Run details" table; the template prefers it over `verdict`. */
export interface ReportHeadline {
  verdict: string;
  tone: "good" | "warn" | "bad";
  passed: number;
  total: number;
  elapsed: string;
  tokens: string | null;
  devices: ReportDeviceCount[];
  manual: number;
  testErrors: number;
  /** Failed visual executions triage retired as intentional layout: neither test errors nor missing coverage. */
  layoutFlags: number;
  note: string;
  tests: Record<string, ReportTest>;
  details: ReportDetailRow[];
}

export interface ReportConfig {
  title: string;
  meta: string;
  verdict: { title: string; tone: "good" | "bad"; points: string[] };
  headline: ReportHeadline;
  bugsNote: string;
  extraKpis: ReportKpi[];
  runDir: string;
  out: string;
  imageWidth: number;
  docs: ReportDocConfig[];
  bugsDir: string;
  bugIdPrefix: string;
  /** Present when the run compiled walkthroughs; `build_report.py` renders "What was tested" from it. */
  walkthroughs?: ReportWalkthroughs;
}

const DOC_NAMES: Record<Agent, string> = { functional: "Functional", chaos: "Chaos", visual: "Visual" };

export function walkthroughsOf({ summary }: { summary: RunSummary }): WalkthroughRunFile | null {
  return summary.model.walkthroughs.status === "ok" ? summary.model.walkthroughs.value : null;
}

/** The functional doc is "Walkthroughs" when the run compiled its FN- tests from walkthrough docs. */
function docNameOf({ summary, agent }: { summary: RunSummary; agent: Agent }): string {
  return agent === "functional" && walkthroughsOf({ summary }) !== null ? "Walkthroughs" : DOC_NAMES[agent];
}

/** `<doc code> <title>:` for the walkthrough step a scenario was compiled from; null otherwise. */
function walkthroughPrefix({ summary, scenarioId }: { summary: RunSummary; scenarioId: string }): string | null {
  for (const doc of walkthroughsOf({ summary })?.docs ?? []) {
    const step = doc.steps.find((candidate) => candidate.key === scenarioId);
    if (step !== undefined) {
      return `${doc.code}: ${step.title}.`;
    }
  }
  return null;
}

/** Verdict points for walkthrough docs and steps that never execute; null-safe when the run has no walkthroughs. */
function walkthroughPoints({ summary }: { summary: RunSummary }): string[] {
  const walkthroughs = walkthroughsOf({ summary });
  if (walkthroughs === null) {
    return [];
  }
  const points: string[] = [];
  const reused = walkthroughs.docs.filter((doc) => doc.state === "reused").map((doc) => doc.code);
  const written = walkthroughs.docs.filter((doc) => doc.state === "written").map((doc) => doc.code);
  points.push(
    `Walkthrough docs (${walkthroughs.docs.length}): ${written.length} written${written.length === 0 ? "" : ` (${written.join(", ")})`}, ${reused.length} reused${reused.length === 0 ? "" : ` (${reused.join(", ")})`}.`,
  );
  const listSteps = (compiled: "manual" | "destructive-skipped"): string =>
    walkthroughs.docs
      .flatMap((doc) => doc.steps.flatMap((step) => (step.compiled === compiled ? [`${step.key}: ${step.skipReason ?? ""}`] : [])))
      .join("; ");
  const manual = listSteps("manual");
  if (manual !== "") {
    points.push(`Manual steps (not executed, not counted): ${manual}.`);
  }
  const skipped = listSteps("destructive-skipped");
  if (skipped !== "") {
    points.push(`Destructive steps skipped on a public target (not executed, not counted): ${skipped}.`);
  }
  const skippedDocs = (walkthroughs.skipped ?? []).map((doc) => `${doc.file}: ${doc.reason}`).join("; ");
  if (skippedDocs !== "") {
    points.push(`Walkthrough docs skipped (not executed, not counted): ${skippedDocs}.`);
  }
  return points;
}

function screenshotsOf({ evidence, runFolder }: { evidence: string; runFolder: string }): string[] {
  return evidence
    .split(/\s+/)
    .filter((token) => IMAGE_EXTENSIONS.some((extension) => token.toLowerCase().endsWith(extension)))
    .map((token) => absoluteEvidencePath({ runFolder, path: token }));
}

/**
 * The report's "What was tested" input: each walkthrough doc and step with its executions (verdict and absolute
 * screenshots, linked by execution key) and its retirement reason. Manual and skipped steps have no executions.
 */
function walkthroughsConfig({ summary }: { summary: RunSummary }): ReportWalkthroughs | null {
  const walkthroughs = walkthroughsOf({ summary });
  if (walkthroughs === null) {
    return null;
  }
  const runFolder = summary.model.paths.runFolder;
  const scenarioByExecution = new Map(summary.executions.map((execution) => [execution.executionKey, execution.scenarioId]));
  return {
    docs: walkthroughs.docs.map((doc) => ({
      code: doc.code,
      title: doc.title,
      state: doc.state,
      unverified: doc.unverified,
      openQuestions: doc.openQuestions,
      steps: doc.steps.map((step) => {
        const retired = summary.retired.filter((result) => scenarioByExecution.get(result.executionKey) === step.key);
        return {
          key: step.key,
          title: step.title,
          intent: step.intent,
          do: step.do,
          expect: step.expect,
          evidence: step.evidence,
          compiled: step.compiled,
          skipReason: step.skipReason,
          destructive: step.destructive,
          precondition: step.precondition,
          manual: step.manual,
          manualReason: step.manualReason,
          retiredReason: retired.length === 0 ? null : retired.map((result) => `${result.executionKey}: ${result.reason}`).join("; "),
          executions: summary.executions
            .filter((execution) => execution.scenarioId === step.key)
            .map((execution) => ({ executionKey: execution.executionKey, status: execution.status, screenshots: screenshotsOf({ evidence: execution.evidence, runFolder }) })),
        };
      }),
    })),
  };
}
const PROJECTION_DIR = "run-projection";
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];

export interface ReportLocations {
  reportDir: string;
  configPath: string;
  htmlPath: string;
  projectedRunDir: string;
  projectedBugsDir: string;
}

export function reportLocations({ reportDir }: { reportDir: string }): ReportLocations {
  return {
    reportDir,
    configPath: join(reportDir, "report.config.json"),
    htmlPath: join(reportDir, "report.html"),
    projectedRunDir: join(reportDir, PROJECTION_DIR),
    projectedBugsDir: join(reportDir, "bugs"),
  };
}

function formatElapsed({ startedAt, endedAt }: { startedAt: string; endedAt: string }): string {
  const seconds = Math.max(0, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
}

function formatCost({ metrics }: { metrics: RunMetrics }): string | null {
  const { cost } = metrics;
  if (cost.recordedCostUsd === null) {
    return null;
  }
  return `$${cost.recordedCostUsd.toFixed(2)} recorded (${cost.stepsWithRecordedCost}/${cost.totalSteps} steps; not total run cost)`;
}

function deviceOf({ profile }: { profile: PlanExecution["profile"] }): ReportDevice {
  return profile.screen.touch || profile.screen.viewport.width < 768 ? "mobile" : "desktop";
}

function stepTitleOf({ summary, scenarioId }: { summary: RunSummary; scenarioId: string }): string | null {
  for (const doc of walkthroughsOf({ summary })?.docs ?? []) {
    const step = doc.steps.find((candidate) => candidate.key === scenarioId);
    if (step !== undefined) {
      return step.title;
    }
  }
  return null;
}

function compactNumber({ value }: { value: number }): string {
  return value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}k` : String(value);
}

function capitalize({ text }: { text: string }): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function manualCountOf({ summary }: { summary: RunSummary }): number {
  return (walkthroughsOf({ summary })?.docs ?? []).flatMap((doc) => doc.steps).filter((step) => step.compiled === "manual").length;
}

function oneLine({ text }: { text: string }): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const sentence = flat.split(/(?<=[.;])\s/, 1)[0] ?? flat;
  return sentence.length > 140 ? `${sentence.slice(0, 137)}...` : sentence;
}

function layoutFlagCountOf({ summary }: { summary: RunSummary }): number {
  const retiredKeys = new Set(summary.retired.map((result) => result.executionKey));
  return summary.executions.filter((execution) => execution.status === "FAIL" && execution.agent === "visual" && retiredKeys.has(execution.executionKey)).length;
}

function reachCoverageOf({ summary }: { summary: RunSummary }): ReturnType<typeof coverageOf> {
  const coverage = coverageOf({ summary });
  const layoutFlags = layoutFlagCountOf({ summary });
  return { ...coverage, testErrors: coverage.testErrors - layoutFlags, notReached: coverage.notReached - layoutFlags };
}

export function incompleteTextOf({ summary }: { summary: RunSummary }): string | null {
  const coverage = reachCoverageOf({ summary });
  const manual = manualCountOf({ summary });
  if (coverage.notReached === 0 && manual === 0) {
    return null;
  }
  if (coverage.notReached === 0) {
    return `⚠ Incomplete: ${manual} manual step(s) not tested`;
  }
  const causes = [
    coverage.testErrors > 0 ? `${coverage.testErrors} test error(s)` : null,
    coverage.failedUnresolved > 0 ? `${coverage.failedUnresolved} failed` : null,
    coverage.blocked > 0 ? `${coverage.blocked} blocked` : null,
    coverage.skipped > 0 ? `${coverage.skipped} skipped` : null,
  ].filter((part) => part !== null);
  const reason = causes.length === 1 && coverage.testErrors > 0 ? "test errors" : causes.join(", ");
  return `⚠ Incomplete: ${coverage.notReached} of ${coverage.planned} tests didn't reach the feature (${reason})`;
}

function headlineVerdict({ summary, metrics }: { summary: RunSummary; metrics: RunMetrics }): Pick<ReportHeadline, "verdict" | "tone"> {
  const counts = countExecutions({ executions: summary.executions });
  const bugs = summary.confirmed.length;
  if (zeroRunText({ counts }) !== null) {
    return { verdict: "⚠️ No checks ran", tone: "warn" };
  }
  if (metrics.terminalState !== "finished") {
    return { verdict: `⚠️ ${capitalize({ text: metrics.terminalState })} · ${bugs} bug(s) so far`, tone: "warn" };
  }
  const incomplete = incompleteTextOf({ summary });
  if (bugs > 0) {
    const found = `🐞 Finished · ${bugs} bug(s) · ${metrics.fixesVerified} fix(es) verified`;
    return { verdict: incomplete === null ? found : `${found} · ${incomplete}`, tone: "bad" };
  }
  const knownBugs = new Set(summary.known.map((result) => `${result.knownBug.runId}/${result.knownBug.bugId}`)).size;
  if (knownBugs > 0) {
    const known = `🐞 Finished · ${knownBugs} known bug(s), still present`;
    return { verdict: incomplete === null ? known : `${known} · ${incomplete}`, tone: "bad" };
  }
  if (counts.failed > 0 && summary.model.record.config.mode === "report-only" && summary.model.triage.status !== "ok") {
    return { verdict: `⚠️ Finished · ${counts.failed} failed, not triaged`, tone: "warn" };
  }
  if (incomplete !== null) {
    return { verdict: `${incomplete} · no bugs found in what ran`, tone: "warn" };
  }
  return { verdict: "✅ Finished · no bugs", tone: "good" };
}

export function headlineOf({ summary, metrics }: { summary: RunSummary; metrics: RunMetrics }): ReportHeadline {
  const config = summary.model.record.config;
  const counts = countExecutions({ executions: summary.executions });
  const spans = readTimings({ paths: summary.model.paths }).agents;
  const totalTokens = totalTokensOf({ spans });
  const profileByKey = new Map(summary.planExecutions.map((execution) => [execution.executionKey, execution.profile]));
  const tests: Record<string, ReportTest> = {};
  const deviceCounts = new Map<ReportDevice, ReportDeviceCount>();
  for (const execution of summary.executions) {
    const profile = profileByKey.get(execution.executionKey);
    const device = profile === undefined ? "desktop" : deviceOf({ profile });
    const label = stepTitleOf({ summary, scenarioId: execution.scenarioId }) ?? execution.scenarioId.replace(/^(FN|CH|VS)-/, "");
    const retiredResult = summary.retired.find((result) => result.executionKey === execution.executionKey);
    const knownResult = summary.known.find((result) => result.executionKey === execution.executionKey);
    tests[execution.executionKey] = {
      device,
      label,
      testError: retiredResult !== undefined && execution.status === "FAIL",
      reason: retiredResult !== undefined ? oneLine({ text: retiredResult.reason }) : knownResult !== undefined ? oneLine({ text: knownResult.reason }) : null,
    };
    const entry = deviceCounts.get(device) ?? { device, passed: 0, total: 0 };
    entry.total += 1;
    entry.passed += execution.status === "PASS" ? 1 : 0;
    deviceCounts.set(device, entry);
  }
  const manual = manualCountOf({ summary });
  const orchestrator = totalTokensOf({ spans: spans.filter((span) => span.role === "orchestrator") });
  const subagents = totalTokensOf({ spans: spans.filter((span) => span.role !== "orchestrator") });
  const tokenValue = (value: number | null): string => (value === null ? "unknown" : value.toLocaleString("en-US"));
  const cost = formatCost({ metrics });
  const details: ReportDetailRow[] = [
    { label: "Target", value: `\`${config.appUrl}\`` },
    { label: "Commit", value: config.commitSha === NO_GIT_COMMIT ? "no git repository" : `\`${config.commitSha.slice(0, 7)}\`` },
    { label: "Elapsed", value: formatElapsed({ startedAt: metrics.startedAt, endedAt: metrics.endedAt }) },
    { label: "Tokens", value: spans.length === 0 ? "not recorded" : `${tokenValue(totalTokens)} (orchestrator ${tokenValue(orchestrator)}, subagents ${tokenValue(subagents)})` },
    { label: "Concurrency", value: `requested ${metrics.concurrency.requested} · validated ${metrics.concurrency.validated} · effective ${metrics.concurrency.effective}` },
    { label: "Executions", value: `${counts.planned} planned · ${counts.passed} passed · ${counts.failed} failed · ${counts.blocked} blocked · ${counts.skipped} skipped` },
    { label: "Triage", value: `flaky ${metrics.flakyFailures} · inconclusive ${metrics.inconclusiveRetries} · retired ${metrics.retiredTests ?? 0}` },
    { label: "Repro / fix", value: `repros ${metrics.reprosFailedAsExpected}/${summary.confirmed.length} · fixes verified ${metrics.fixesVerified}/${summary.confirmed.length}` },
  ];
  const appResults = appResultsOf({ summary });
  if (appResults.length > 0) {
    details[0] = { label: "Target", value: appResults.map((result) => `${result.app} \`${result.appUrl}\``).join(" · ") };
    details.push({ label: "Apps", value: appResults.map((result) => `${result.app} ${result.passed}/${result.total} passed`).join(" · ") });
  }
  const coverage = diffCoverageOf({ summary });
  if (coverage !== null) {
    const uncovered = coverage.controls.filter((control) => control.coveredBy.length === 0).map((control) => `${control.file}:${control.line}${control.name === null ? "" : ` "${control.name}"`}`);
    details.push({ label: "Diff coverage", value: `${coverageText({ coverage })}${uncovered.length === 0 ? "" : `; untouched: ${uncovered.slice(0, 10).join(", ")}${uncovered.length > 10 ? ` +${uncovered.length - 10} more` : ""}`}` });
  }
  const healed = healedSteps({ summary }).length;
  if (healed > 0) {
    details.push({ label: "Healed steps", value: `${healed} (passed with a warning; update the tests)` });
  }
  if (cost !== null) {
    details.push({ label: "Cost", value: cost });
  }
  if (summary.problems.length > 0) {
    details.push({ label: "Artifact problems", value: summary.problems.map((problem) => `${problem.message} (${relative(summary.model.paths.runFolder, problem.path) || "run folder"})`).join("; ") });
  }
  return {
    ...headlineVerdict({ summary, metrics }),
    passed: counts.passed,
    total: counts.planned,
    elapsed: formatElapsed({ startedAt: metrics.startedAt, endedAt: metrics.endedAt }),
    tokens: totalTokens === null ? null : compactNumber({ value: totalTokens }),
    devices: (["desktop", "mobile"] as const).flatMap((device) => {
      const entry = deviceCounts.get(device);
      return entry === undefined ? [] : [entry];
    }),
    manual,
    testErrors: reachCoverageOf({ summary }).testErrors,
    layoutFlags: layoutFlagCountOf({ summary }),
    note: `Simulated in headless ${config.engines.map((engine) => capitalize({ text: engine })).join(", ")}; not real devices.`,
    tests,
    details,
  };
}

function verdictOf({ summary, metrics }: { summary: RunSummary; metrics: RunMetrics }): ReportConfig["verdict"] {
  const counts = countExecutions({ executions: summary.executions });
  const zeroRun = zeroRunText({ counts });
  const healed = healedSteps({ summary });
  const healedKeys = healedPassedKeys({ summary });
  const healedExecutions = summary.executions.filter((execution) => healedKeys.has(execution.executionKey)).length;
  const passedText = healedExecutions === 0 ? `${counts.passed} passed` : `${counts.passed} passed (${healedExecutions} healed)`;
  const partial = metrics.terminalState !== "finished";
  const bugIds = summary.confirmed.map((bug) => bug.bugId);
  const points: string[] = [
    zeroRun ?? `**${counts.planned}** initial executions planned: ${passedText}, ${counts.failed} failed, ${counts.blocked} blocked, ${counts.skipped} skipped (${counts.run} run; ${metrics.distinctLogicalScenarios} distinct scenarios).`,
    zeroRun !== null
      ? `${counts.blocked} blocked, ${counts.skipped} skipped: checks that never executed confirm nothing about the site.`
      : summary.confirmed.length === 0 && counts.failed > 0 && summary.model.record.config.mode === "report-only" && summary.model.triage.status !== "ok"
        ? `**${counts.failed} failed check(s) (not triaged: report-only run).** Failed executions stay counted as failed; no model triage ran, so none is confirmed or ruled out.`
        : summary.confirmed.length === 0
          ? `**No confirmed bugs.** ${counts.failed} failed execution(s) remain counted as failed; flaky ${metrics.flakyFailures}, inconclusive ${metrics.inconclusiveRetries}, retired ${metrics.retiredTests ?? 0}.`
          : `**${summary.confirmed.length}** confirmed bug(s): ${bugIds.join(", ")}. Flaky failures ${metrics.flakyFailures}, inconclusive retries ${metrics.inconclusiveRetries} and retired tests ${metrics.retiredTests ?? 0} stay in the failed count, never in bug cards.`,
    `Repros failing as expected: ${metrics.reprosFailedAsExpected}/${summary.confirmed.length}; fixes verified: ${metrics.fixesVerified}/${summary.confirmed.length} (each patch verified alone).`,
    `Concurrency: requested ${metrics.concurrency.requested}, validated ${metrics.concurrency.validated}, effective ${metrics.concurrency.effective}; peak ${metrics.concurrency.peakContexts} contexts, ${metrics.concurrency.peakPages} pages, ${metrics.concurrency.peakProcesses} browser process(es).`,
  ];
  const noBugsToFix = summary.terminal.status === "ended" && summary.terminal.outcome === "no-bugs-to-fix";
  if (noBugsToFix) {
    points.push("**No bugs to fix:** triage confirmed zero bugs (every failure passed on retry, was retired or flaky), so reproduce, fix and verify were skipped and the run finished.");
  }
  const retired = retiredText({ summary });
  if (retired !== null) {
    points.push(`**${summary.retired.length}** retired test(s) (authoring errors, not replayed by verify): ${retired}.`);
  }
  points.push(...walkthroughPoints({ summary }));
  points.push(tokensText({ spans: readTimings({ paths: summary.model.paths }).agents }));
  // A healed step is a pass with a warning: the verdict says so instead of leaving the count unexplained.
  if (healed.length > 0) {
    const inPassing = healedExecutions === 0 ? "" : ` in ${healedExecutions} passing execution(s)`;
    points.push(
      `**${healed.length}** healed step(s)${inPassing}: the vision model clicked targets the tests could not find. A healed step is a pass with a warning; update your tests.`,
    );
  }
  if (partial) {
    points.push(`**Partial run (${metrics.terminalState}):** ${metrics.terminalReason ?? "no reason recorded"}. Missing executions are counted BLOCKED.`);
  } else if (summary.problems.length > 0) {
    points.push(`${summary.problems.length} artifact problem(s) recorded: ${summary.problems.slice(0, 2).map((problem) => problem.message).join("; ")}.`);
  } else {
    const cost = formatCost({ metrics });
    points.push(cost === null ? "Model cost not recorded for this run." : `Model cost: ${cost}.`);
  }
  const good = zeroRun === null && !partial && summary.confirmed.length === 0 && counts.failed === 0 && summary.problems.length === 0;
  const title = zeroRun !== null
    ? "No checks ran"
    : partial
      ? `Partial run (${metrics.terminalState}): ${summary.confirmed.length} confirmed bug(s) so far`
      : summary.confirmed.length === 0
        ? counts.failed > 0 && summary.model.record.config.mode === "report-only" && summary.model.triage.status !== "ok"
          ? `${counts.failed} failed check(s), not triaged (report-only)`
          : noBugsToFix
            ? "No confirmed bugs, no bugs to fix"
            : "No confirmed bugs"
        : `${summary.confirmed.length} confirmed bug(s), ${metrics.fixesVerified} fix(es) verified`;
  return { title, tone: good ? "good" : "bad", points };
}

export interface BuildReportConfigParams {
  summary: RunSummary;
  metrics: RunMetrics;
  locations: ReportLocations;
}

export function buildReportConfig({ summary, metrics, locations }: BuildReportConfigParams): ReportConfig {
  const config = summary.model.record.config;
  const cost = formatCost({ metrics });
  const commitLabel = config.commitSha === NO_GIT_COMMIT ? "no git repository" : `commit \`${config.commitSha.slice(0, 7)}\``;
  const extraKpis: ReportKpi[] = [
    { value: String(metrics.confirmedBugs), label: "bugs found (confirmed)" },
    { value: `${metrics.fixesVerified} / ${metrics.confirmedBugs}`, label: "fixes verified" },
    { value: formatElapsed({ startedAt: metrics.startedAt, endedAt: metrics.endedAt }), label: "elapsed" },
  ];
  if (cost !== null) {
    extraKpis.push({ value: `$${(metrics.cost.recordedCostUsd ?? 0).toFixed(2)}`, label: `recorded cost, ${metrics.cost.stepsWithRecordedCost}/${metrics.cost.totalSteps} steps` });
  }
  const walkthroughs = walkthroughsConfig({ summary });
  return {
    title: `Sentra run ${config.runId}`,
    meta: `Target \`${config.appUrl}\` (repo \`${config.repoPath}\`), ${commitLabel}; local headless engines ${config.engines.join(", ")}, driven by the Sentra runner (${metrics.terminalState}).`,
    verdict: verdictOf({ summary, metrics }),
    headline: headlineOf({ summary, metrics }),
    bugsNote: "Bug cards are deduplicated confirmed defects (SN-n). Flaky and inconclusive observations stay in triage.json and never become bug cards; a failed scenario without a card is flaky, inconclusive or not yet triaged.",
    extraKpis,
    runDir: locations.projectedRunDir,
    out: "report.html",
    imageWidth: 1280,
    docs: config.agents.map((agent) => ({ id: AGENT_FOLDER[agent], name: docNameOf({ summary, agent }) })),
    bugsDir: locations.projectedBugsDir,
    bugIdPrefix: "SN-",
    ...(walkthroughs === null ? {} : { walkthroughs }),
  };
}

function cellText({ value }: { value: string }): string {
  return value.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ").trim();
}

function symlinkImages({ source, target }: { source: string; target: string }): void {
  if (!existsSync(source)) {
    return;
  }
  for (const entry of readdirSync(source)) {
    const full = join(source, entry);
    if (statSync(full).isDirectory()) {
      symlinkImages({ source: full, target: join(target, entry) });
    } else if (IMAGE_EXTENSIONS.some((extension) => entry.toLowerCase().endsWith(extension))) {
      mkdirSync(target, { recursive: true });
      const link = join(target, entry);
      if (!existsSync(link)) {
        createFsLinkSync({ target: full, linkPath: link }); // Windows: file symlink, or a copy when symlinks are not permitted
      }
      for (const sidecar of [".thumb", ".full"]) {
        const sidecarSource = `${full}${sidecar}`;
        const sidecarLink = `${link}${sidecar}`;
        if (existsSync(sidecarSource) && !existsSync(sidecarLink)) {
          createFsLinkSync({ target: sidecarSource, linkPath: sidecarLink });
        }
      }
    }
  }
}

function projectedStatus({ summary, bug }: { summary: RunSummary; bug: ConfirmedBug }): BugNoteFrontmatter["status"] {
  if (summary.verifiedBugIds.includes(bug.bugId)) {
    return "fixed";
  }
  return summary.verifyByBug.get(bug.bugId)?.kind === "result" ? "unverified" : "open";
}

/**
 * One healed step as the report must show it: original target, the screenshot already captured for the
 * step (never a new one) and the instruction to update the test.
 */
function healedStepText({ step, runFolder }: { step: HealedStepView; runFolder: string }): string {
  const screenshot =
    step.screenshotPath === null ? "no screenshot captured" : absoluteEvidencePath({ runFolder, path: step.screenshotPath });
  const point = step.clickPoint === null ? "" : `, clicked at ${step.clickPoint.x},${step.clickPoint.y}`;
  return `Healed by vision: "${step.originalTarget}" not found${point} (screenshot ${screenshot}). Update your test.`;
}

function healedByExecution({ summary }: { summary: RunSummary }): Map<string, HealedStepView[]> {
  const byExecution = new Map<string, HealedStepView[]>();
  for (const step of healedSteps({ summary })) {
    if (step.executionKey === null) {
      continue;
    }
    const steps = byExecution.get(step.executionKey) ?? [];
    steps.push(step);
    byExecution.set(step.executionKey, steps);
  }
  return byExecution;
}

/**
 * Report inputs projected from the same validated model as chat and metrics: every planned execution gets a
 * findings row (missing ones as BLOCKED), bug notes carry verified status, and legacy flaky notes get priority
 * none so the template cannot count them as bugs. The run folder itself is never modified.
 */
export function writeReportInputs({ summary, locations }: { summary: RunSummary; locations: ReportLocations }): void {
  const { model } = summary;
  const healedStepsByExecution = healedByExecution({ summary });
  const appOfExecution = executionAppsOf({ summary });
  for (const agent of model.record.config.agents) {
    const folder = AGENT_FOLDER[agent];
    const directory = join(locations.projectedRunDir, folder);
    mkdirSync(directory, { recursive: true });
    const rows = summary.executions
      .filter((execution) => execution.agent === agent)
      .map((execution, position) => ({ execution, position, app: appOfExecution.get(execution.executionKey) ?? "" }))
      .sort((left, right) => left.app.localeCompare(right.app) || left.position - right.position)
      .map(({ execution, app }) => {
        const recorded = findRecordedDetail({ summary, agent, executionKey: execution.executionKey });
        const evidence = execution.evidence
          .split(/\s+/)
          .filter((token) => token !== "")
          .map((token) => (/[./]/.test(token) ? absoluteEvidencePath({ runFolder: model.paths.runFolder, path: token }) : token))
          .join(" ");
        const healed = healedStepsByExecution.get(execution.executionKey) ?? [];
        // Healed rows stay PASS (the status word is unchanged); the suffix only carries the count.
        const status = healed.length === 0 ? execution.status : `${execution.status} (${healed.length} healed)`;
        const observed = [app === "" ? "" : `[${app}]`, walkthroughPrefix({ summary, scenarioId: execution.scenarioId }) ?? "", execution.observed, ...healed.map((step) => healedStepText({ step, runFolder: model.paths.runFolder }))]
          .filter((part) => part !== "")
          .join(" ");
        const healedEvidence = healed
          .flatMap((step) =>
            step.screenshotPath === null ? [] : [absoluteEvidencePath({ runFolder: model.paths.runFolder, path: step.screenshotPath })],
          )
          .join(" ");
        const evidenceText = [evidence, healedEvidence].filter((part) => part !== "").join(" ");
        return `| ${cellText({ value: execution.executionKey })} | ${cellText({ value: status })}${recorded === "" ? "" : ` ${cellText({ value: recorded })}`} | ${cellText({ value: observed })} | ${cellText({ value: evidenceText })} |`;
      });
    writeFileSync(
      join(directory, "findings.md"),
      [`# ${docNameOf({ summary, agent })} findings`, "", "## Results", "", "| ID | Status | Observed | Evidence |", "|---|---|---|---|", ...rows, ""].join("\n"),
      "utf8",
    );
    symlinkImages({ source: join(model.paths.runFolder, folder), target: directory });
  }

  mkdirSync(locations.projectedBugsDir, { recursive: true });
  for (const bug of summary.confirmed) {
    if (bug.note === null) {
      // The confirmed record stays counted: project an explicitly incomplete card so report KPIs match chat and metrics.
      writeFileSync(
        join(locations.projectedBugsDir, `${bug.bugId}.md`),
        [
          "---",
          `id: ${bug.bugId}`,
          "priority: medium",
          "qa-severity: unknown",
          `status: ${projectedStatus({ summary, bug })}`,
          `area: ${bug.area}`,
          `refs: ${bug.executionKeys.join(", ")}`,
          "---",
          `# ${bug.bugId}: ${bug.title.replace(/\s+/g, " ").trim()} (INCOMPLETE: bug note missing)`,
          "",
          `- **Defect:** confirmed in triage.json (signature \`${bug.defectSignature}\`); the bug note is missing or unreadable, so severity and repro steps are unknown`,
          `- **Scenario:** ${bug.executionKeys.join(", ")}`,
          `- **Found:** ${bug.agent ?? "unknown"} agent`,
          "",
        ].join("\n"),
        "utf8",
      );
      continue;
    }
    const frontmatter: BugNoteFrontmatter = {
      ...bug.note.frontmatter,
      priority: PRIORITY_BY_SEVERITY[bug.note.frontmatter.severity],
      status: projectedStatus({ summary, bug }),
      scenarioRefs: bug.executionKeys,
    };
    writeFileSync(
      join(locations.projectedBugsDir, bugNoteFileName({ id: bug.bugId, title: bug.note.body.title })),
      serializeBugNote({ frontmatter, body: bug.note.body }),
      "utf8",
    );
  }
  for (const legacy of model.legacyFlakyNotes) {
    const raw = readFileSync(legacy.path, "utf8");
    const rawDirectory = join(locations.reportDir, "legacy-flaky");
    mkdirSync(rawDirectory, { recursive: true });
    writeFileSync(join(rawDirectory, relative(dirname(legacy.path), legacy.path)), raw, "utf8");
    const fileId = /^SN-\d+$/.test(legacy.id) ? legacy.id : "SN-0";
    writeFileSync(
      join(locations.projectedBugsDir, `${fileId} legacy flaky ${legacy.id.replace(/[^A-Za-z0-9-]/g, "")}.md`),
      [
        "---",
        `id: ${legacy.id}`,
        "priority: none",
        "qa-severity: ",
        "status: open",
        "area: legacy flaky observation",
        "refs: ",
        "---",
        `# ${legacy.id}: Legacy flaky observation (not a bug)`,
        "",
        "- **Defect:** imported flaky observation; counted as flaky, never as a confirmed bug",
        `- **Note:** raw note retained unchanged at ${join(rawDirectory, relative(dirname(legacy.path), legacy.path))}`,
        "",
      ].join("\n"),
      "utf8",
    );
  }
}

function findRecordedDetail({ summary, agent, executionKey }: { summary: RunSummary; agent: Agent; executionKey: string }): string {
  const read = summary.model.findings[agent];
  if (read.status !== "ok") {
    return "";
  }
  return read.value.find((row) => row.scenarioKey === executionKey)?.statusDetail ?? "";
}
