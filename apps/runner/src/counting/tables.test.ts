import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import { RunMetricsSchema, TriageFileSchema } from "@sentra/contracts";
import type { TriageResult } from "@sentra/contracts";
import { createTriageRecordHandler } from "../commands/triage";
import { runPathsFor } from "../run/run-folder";
import type { RunPaths } from "../run/run-folder";
import { parseBugNote } from "./bug-notes";
import { loadSummary } from "./load-summary";
import type { RunLocator } from "./load-summary";
import { buildMetrics } from "./metrics";
import { readRun } from "./read-run";
import { buildReportConfig, reportLocations } from "./report-config";
import { renderTable } from "./tables";
import type { RunSummary } from "./summary";

type Variant = "full" | "partial" | "zero-bug";

const FIXTURES = fileURLToPath(new URL("../../test-fixtures/run-sample/", import.meta.url));
const RUN_IDS: Record<Variant, string> = { full: "2026-11-28-full", partial: "2026-11-28-partial", "zero-bug": "2026-11-28-zero" };
const workDirs: string[] = [];

interface PreparedRun {
  runId: string;
  paths: RunPaths;
  locator: RunLocator;
}

/** Copies a fixture run folder into `<tmp>/.sentra/runs/<id>` so the real path helpers apply. */
function prepareRun({ variant }: { variant: Variant }): PreparedRun {
  const repoPath = mkdtempSync(join(tmpdir(), "sentra-run-sample-"));
  workDirs.push(repoPath);
  const runId = RUN_IDS[variant];
  const paths = runPathsFor({ repoPath, runId });
  mkdirSync(paths.runFolder, { recursive: true });
  cpSync(join(FIXTURES, variant), paths.runFolder, { recursive: true });
  return { runId, paths, locator: { locateRun: () => ({ paths }) } };
}

function summaryOf({ variant }: { variant: Variant }): RunSummary {
  const run = prepareRun({ variant });
  const loaded = loadSummary({ locator: run.locator, runId: run.runId });
  if (loaded.status !== "ok") {
    throw new Error(`fixture ${variant} did not load: ${loaded.message}`);
  }
  return loaded.summary;
}

after(() => {
  for (const directory of workDirs) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("fixture run folders parse through contracts", () => {
  for (const variant of ["full", "partial", "zero-bug"] as const) {
    it(`reads ${variant} without problems`, () => {
      const run = prepareRun({ variant });
      const read = readRun({ paths: run.paths });
      assert.equal(read.status, "ok");
      if (read.status === "ok") {
        assert.deepEqual(read.model.problems, []);
      }
    });
  }
});

describe("full run (confirmed + flaky + inconclusive)", () => {
  const summary = summaryOf({ variant: "full" });
  const metrics = buildMetrics({ summary });

  it("counts initial executions: planned = passed + failed + blocked + skipped, run = passed + failed", () => {
    assert.equal(metrics.status, "ok");
    if (metrics.status !== "ok") return;
    assert.deepEqual(metrics.metrics.executions, { planned: 9, run: 7, passed: 2, failed: 5, blocked: 1, skipped: 1 });
    assert.equal(metrics.metrics.distinctLogicalScenarios, 7);
    assert.equal(RunMetricsSchema.safeParse(metrics.metrics).success, true);
  });

  it("deduplicates confirmed defects across profile variants and keeps every execution reference", () => {
    assert.deepEqual(summary.confirmed.map((bug) => bug.bugId), ["SN-1", "SN-2"]);
    assert.deepEqual(summary.confirmed[0]?.executionKeys, ["CH-DBLS-IU", "CH-DBLS-SC"]);
  });

  it("excludes flaky and inconclusive from confirmed bugs but keeps them in the failed count", () => {
    if (metrics.status !== "ok") return;
    assert.equal(metrics.metrics.confirmedBugs, 2);
    assert.equal(metrics.metrics.flakyFailures, 1);
    assert.equal(metrics.metrics.inconclusiveRetries, 1);
    const failedKeys = summary.executions.filter((execution) => execution.status === "FAIL").map((execution) => execution.executionKey);
    assert.ok(failedKeys.includes("FN-OFAL-SF"));
    assert.ok(failedKeys.includes("VS-FILT-ML"));
  });

  it("triage table has the PRD columns and scenario keys without severity for flaky/inconclusive rows", () => {
    const table = renderTable({ summary, phase: "triage" });
    assert.match(table, /\| ID \| Severity \| Title \| Location \| Agent \| Status \|/);
    assert.match(table, /\| FN-OFAL-SF \| {2}\|.*\| Flaky \|/);
    assert.match(table, /\| VS-FILT-ML \| {2}\|.*\| Inconclusive \|/);
    assert.match(table, /\| SN-1 \| high \|.*\| Confirmed \|/);
  });

  it("equal script errors never count as a reproduction", () => {
    const table = renderTable({ summary, phase: "repro" });
    assert.match(table, /\| SN-1 \|.*\| Fails as expected \|/);
    assert.match(table, /\| SN-2 \|.*\| Could not reproduce: script-error/);
  });

  it("verify requires a valid terminal artifact: pending or absent is Unverified", () => {
    const table = renderTable({ summary, phase: "verify" });
    assert.match(table, /\| SN-1 \| src\/routes\/Cart\.tsx \| Fails 2\/2 \| Passes 2\/2 \|.*\| Verified \|/);
    assert.match(table, /\| SN-2 \|.*Unverified/);
    assert.equal(metrics.status === "ok" ? metrics.metrics.fixesVerified : -1, 1);
  });

  it("report config headline equals metrics", () => {
    if (metrics.status !== "ok") return;
    const config = buildReportConfig({ summary, metrics: metrics.metrics, locations: reportLocations({ reportDir: "/tmp/report" }) });
    assert.equal(config.extraKpis[0]?.value, String(metrics.metrics.confirmedBugs));
    assert.ok(config.verdict.points.length >= 4 && config.verdict.points.length <= 6);
    assert.deepEqual(config.docs.map((doc) => doc.id), ["FN", "CH", "VS"]);
  });
});

describe("partial run", () => {
  const summary = summaryOf({ variant: "partial" });

  it("turns missing initial rows into BLOCKED with the interruption reason", () => {
    const blocked = summary.executions.filter((execution) => execution.status === "BLOCKED");
    assert.deepEqual(blocked.map((execution) => execution.executionKey), ["CH-DBLS-IU", "VS-CATP-ML"]);
    assert.match(blocked[0]?.observed ?? "", /sentra stop/);
  });

  it("marks phases never reached as unavailable, not malformed and not empty successes", () => {
    const { model } = summary;
    assert.equal(model.triage.status, "unavailable");
    assert.equal(model.verify.status, "unavailable");
    assert.equal(model.reproResults.status, "unavailable");
  });

  it("cannot look successfully finished", () => {
    const metrics = buildMetrics({ summary });
    assert.equal(metrics.status === "ok" ? metrics.metrics.terminalState : null, "cancelled");
    assert.match(renderTable({ summary, phase: "final" }), /Run cancelled: .*Partial results/);
  });
});

describe("zero confirmed bugs", () => {
  const summary = summaryOf({ variant: "zero-bug" });

  it("says No confirmed bugs, shows scenario totals and does not hide the failed scenario", () => {
    const table = renderTable({ summary, phase: "final" });
    assert.match(table, /No confirmed bugs\. Scenario executions: 3 planned, 3 run, 2 passed, 1 failed/);
    assert.match(renderTable({ summary, phase: "triage" }), /\| FN-OFAL-SF \| {2}\|.*\| Flaky \|/);
  });

  it("maps a legacy flaky note to a report-only projection that is never a bug", () => {
    assert.equal(summary.confirmed.length, 0);
    assert.deepEqual(summary.model.legacyFlakyNotes.map((legacy) => legacy.id), ["SN-9"]);
    const raw = readFileSync(summary.model.legacyFlakyNotes[0]?.path ?? "", "utf8");
    assert.deepEqual(parseBugNote({ text: raw }), { kind: "legacy-flaky", id: "SN-9" });
  });
});

describe("triage record", () => {
  it("assigns bug ids serially, deduplicates by defect signature and refuses a repeat", async () => {
    const run = prepareRun({ variant: "full" });
    rmSync(run.paths.triageJson);
    rmSync(run.paths.bugsDir, { recursive: true });
    mkdirSync(run.paths.bugsDir);
    const full = TriageFileSchema.parse(JSON.parse(readFileSync(join(FIXTURES, "full", "triage.json"), "utf8")));
    const handler = createTriageRecordHandler(run.locator);
    const confirmed = full.results.filter((result) => result.outcome === "confirmed");
    const assigned: string[] = [];
    for (const result of confirmed) {
      const withoutId = { ...result, bugId: undefined };
      const note =
        result.executionKey === "CH-DBLS-SC"
          ? undefined
          : {
              title: result.executionKey === "VS-CATP-ML" ? "Catalog grid overflows" : "Double submit creates two orders",
              agent: result.executionKey === "VS-CATP-ML" ? ("visual" as const) : ("chaos" as const),
              location: "src/routes/Cart.tsx",
              defectSignature: result.defectSignature,
              expected: "one order",
              actual: "two orders",
              setupSteps: [],
              reproSteps: ["do the thing"],
              profiles: [result.profile],
              faultEvidence: [],
              fixture: null,
              screenshotPaths: [],
              severity: "high" as const,
              area: "Checkout",
            };
      const outcome = await handler({ command: "triage record", runId: run.runId, result: withoutId as TriageResult, bugNote: note });
      assert.equal(outcome.ok, true, JSON.stringify(outcome));
      if (outcome.ok && outcome.result.result.outcome === "confirmed") {
        assigned.push(outcome.result.result.bugId ?? "none");
      }
    }
    assert.deepEqual(assigned, ["SN-1", "SN-1", "SN-2"]);
    const first = confirmed[0];
    assert.ok(first !== undefined);
    const repeat = await handler({ command: "triage record", runId: run.runId, result: { ...first, bugId: undefined } });
    assert.equal(repeat.ok, false);
  });
});
