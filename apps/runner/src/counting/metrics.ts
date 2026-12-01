import { AdmissionEventSchema, RunMetricsSchema } from "@sentra/contracts";
import type { ActiveRunPhase, Agent, AgentSpanRole, ExecutionBreakdownRow, GateName, MissingArtifact, RunMetrics, RunResources, RunTimings, StepLogEntry, TimingsSummary } from "@sentra/contracts";
import { existsSync, readFileSync } from "node:fs";
import { readTimings } from "../run/run-folder";
import type { RunPaths } from "../run/run-folder";
import type { ArtifactRead } from "./read-run";
import { countExecutions, runnerLabelFor } from "./summary";
import type { ExecutionCountValues, ExecutionOutcome, RunSummary } from "./summary";
import { healedPassedKeys } from "./tables";

export type BuildMetricsResult = { status: "ok"; metrics: RunMetrics } | { status: "failed"; code: string; message: string };

/** Execution counts plus the contract's `healed`: passed executions that needed at least one healed step. */
interface HealedExecutionCounts extends ExecutionCountValues {
  healed: number;
}

interface HealedCountParams {
  executions: readonly ExecutionOutcome[];
  healedKeys: ReadonlySet<string>;
}

/**
 * An execution with two healed steps counts once: the contract counts executions, not steps. `healedKeys`
 * already holds passed executions only (tables.ts), so a failed execution with a healed step never lands here.
 */
function countWithHealed({ executions, healedKeys }: HealedCountParams): HealedExecutionCounts {
  return {
    ...countExecutions({ executions }),
    healed: executions.filter((execution) => healedKeys.has(execution.executionKey)).length,
  };
}

function describeRead({ read }: { read: ArtifactRead<unknown> }): MissingArtifact | null {
  if (read.status === "ok") {
    return null;
  }
  if (read.status === "malformed") {
    return { artifact: read.path, reason: `malformed: ${read.message}` };
  }
  switch (read.reason.kind) {
    case "phase-not-reached":
      return { artifact: read.path, reason: `phase not reached: ${read.reason.phase}` };
    case "not-applicable":
      return null;
    case "missing":
      return { artifact: read.path, reason: "missing although its phase completed" };
  }
}

function missingArtifactsOf({ summary }: { summary: RunSummary }): MissingArtifact[] {
  const { model } = summary;
  const reads: ArtifactRead<unknown>[] = [
    model.plan,
    model.routes,
    model.triage,
    model.baseline,
    model.capacity,
    model.resources,
    model.steps,
    model.reproResults,
    model.verify,
    ...Object.values(model.findings),
  ];
  const worktrees: MissingArtifact[] =
    model.verify.status === "ok"
      ? model.verify.value.flatMap((entry) =>
          entry.worktree?.status === "absent" ? [{ artifact: entry.worktree.path, reason: `retained fix worktree of ${entry.bugId} is not on disk` }] : [],
        )
      : [];
  return [...reads.map((read) => describeRead({ read })).filter((entry): entry is MissingArtifact => entry !== null), ...worktrees];
}

interface Interval {
  startMs: number;
  endMs: number;
  weight: number;
}

function peakOverlap({ intervals }: { intervals: Interval[] }): number {
  const events = intervals.flatMap((interval) => [
    { at: interval.startMs, delta: interval.weight },
    { at: interval.endMs, delta: -interval.weight },
  ]);
  // Ends sort before starts at the same instant so back-to-back contexts do not count as overlapping.
  events.sort((left, right) => left.at - right.at || left.delta - right.delta);
  let current = 0;
  let peak = 0;
  for (const event of events) {
    current += event.delta;
    peak = Math.max(peak, current);
  }
  return peak;
}

/**
 * P3 journals every context with open/close times in resources.json and never deletes closed entries, so context
 * and page peaks are exact overlaps. Processes carry no end time: each engine process is taken to live from its
 * journaled start (or its first context) to its last context close, or to the run end while a context is open or
 * no context used it. Sequential restarts therefore do not add up.
 */
function peaksFrom({ resources, endedAtMs }: { resources: RunResources; endedAtMs: number }): { processes: number; contexts: number; pages: number } {
  const intervals = resources.contexts.map((context) => ({
    startMs: Date.parse(context.openedAt),
    endMs: context.closedAt === null ? endedAtMs : Date.parse(context.closedAt),
    pageCount: context.pageCount,
    processId: context.processId,
  }));
  const engineStartById = new Map(resources.processes.filter((process) => process.kind === "engine").map((process) => [process.id, Date.parse(process.startedAt)] as const));
  const processIds = new Set([...engineStartById.keys(), ...intervals.flatMap((interval) => (interval.processId === null ? [] : [interval.processId]))]);
  const processIntervals = [...processIds].map((processId): Interval => {
    const own = intervals.filter((interval) => interval.processId === processId);
    const startMs = Math.min(engineStartById.get(processId) ?? Infinity, ...own.map((interval) => interval.startMs));
    const endMs = own.length === 0 ? endedAtMs : Math.max(...own.map((interval) => interval.endMs));
    return { startMs, endMs: Math.max(endMs, startMs + 1), weight: 1 };
  });
  return {
    processes: peakOverlap({ intervals: processIntervals }),
    contexts: peakOverlap({ intervals: intervals.map((interval) => ({ ...interval, weight: 1 })) }),
    pages: peakOverlap({ intervals: intervals.map((interval) => ({ ...interval, weight: interval.pageCount })) }),
  };
}

function median({ values }: { values: number[] }): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** Sums tokens or cost; null when no span in the group reported the value (unknown stays null, never zero). */
function sumKnown({ values }: { values: (number | null)[] }): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length === 0 ? null : known.reduce((total, value) => total + value, 0);
}

interface TimingsSummaryParams {
  timings: RunTimings;
  steps: readonly StepLogEntry[];
}

function spanMs({ startedAt, endedAt }: { startedAt: string; endedAt: string }): number {
  return Math.max(0, Date.parse(endedAt) - Date.parse(startedAt));
}

function buildTimingsSummary({ timings, steps }: TimingsSummaryParams): TimingsSummary {
  const gateNames = [...new Set(timings.gates.map((span) => span.gate))] as GateName[];
  const gates = gateNames.map((gate) => {
    const spans = timings.gates.filter((span) => span.gate === gate);
    const perBug = new Map<string, number>();
    for (const span of spans) {
      if (span.bugId === null) continue;
      perBug.set(span.bugId, (perBug.get(span.bugId) ?? 0) + spanMs(span));
    }
    return {
      gate,
      count: spans.length,
      totalMs: spans.reduce((total, span) => total + spanMs(span), 0),
      p50PerBugMs: median({ values: [...perBug.values()] }),
      browserExecutions: spans.reduce((total, span) => total + span.browserExecutions, 0),
    };
  });
  const waits = timings.slotWaits.map((wait) => spanMs({ startedAt: wait.queuedAt, endedAt: wait.admittedAt }));
  const roles = [...new Set(timings.agents.map((span) => span.role))] as AgentSpanRole[];
  const attemptsByBug = new Map<string, Set<string>>();
  for (const step of steps) {
    if (step.bugId !== undefined) {
      attemptsByBug.set(step.bugId, (attemptsByBug.get(step.bugId) ?? new Set<string>()).add(step.attemptId));
    }
  }
  const perBug = [...attemptsByBug.entries()].map(([bugId, attempts]) => ({ bugId, attempts: attempts.size }));
  return {
    ...(timings.stackWaitMs === undefined ? {} : { stackWaitMs: timings.stackWaitMs }),
    ...(timings.prewarm === undefined ? {} : { prewarm: timings.prewarm }),
    phases: timings.phases.map((span): { phase: ActiveRunPhase; durationMs: number | null } => ({ phase: span.phase, durationMs: span.durationMs })),
    gates,
    slotWait: { count: waits.length, totalMs: waits.reduce((total, wait) => total + wait, 0), maxMs: Math.max(0, ...waits) },
    agentsByRole: roles.map((role) => {
      const spans = timings.agents.filter((span) => span.role === role);
      return {
        role,
        count: spans.length,
        totalDurationMs: spans.reduce((total, span) => total + spanMs(span), 0),
        inputTokens: sumKnown({ values: spans.map((span) => span.inputTokens) }),
        cacheCreationInputTokens: sumKnown({ values: spans.map((span) => span.cacheCreationInputTokens) }),
        cacheReadInputTokens: sumKnown({ values: spans.map((span) => span.cacheReadInputTokens) }),
        outputTokens: sumKnown({ values: spans.map((span) => span.outputTokens) }),
        costUsd: sumKnown({ values: spans.map((span) => span.costUsd) }),
      };
    }),
    replays: { total: perBug.reduce((total, entry) => total + entry.attempts, 0), perBug },
  };
}

function timingsFor({ paths, steps }: { paths: RunPaths; steps: readonly StepLogEntry[] }): TimingsSummary | undefined {
  return existsSync(paths.timingsJson) ? buildTimingsSummary({ timings: readTimings({ paths }), steps }) : undefined;
}

function appliedSlotLimitOf({ paths }: { paths: RunPaths }): number | null {
  if (!existsSync(paths.admissionEventsJsonl)) {
    return null;
  }
  const limits = readFileSync(paths.admissionEventsJsonl, "utf8")
    .split("\n")
    .map((line) => AdmissionEventSchema.safeParse(JSON.parse(line.trim() === "" ? "null" : line)))
    .flatMap((parsed) => (parsed.success && parsed.data.kind !== "cancelled" && parsed.data.to !== null ? [parsed.data.to] : []));
  return limits.length > 0 ? Math.max(...limits) : null;
}

export function buildMetrics({ summary }: { summary: RunSummary }): BuildMetricsResult {
  const { model, terminal } = summary;
  if (terminal.status === "in-progress") {
    return { status: "failed", code: "run-in-progress", message: `run is still in phase ${terminal.phase}; end or stop it first` };
  }
  const missingArtifacts = missingArtifactsOf({ summary });
  const healedKeys = healedPassedKeys({ summary });
  const counts = countWithHealed({ executions: summary.executions, healedKeys });

  const groups = new Map<string, ExecutionBreakdownRow>();
  const agents: { agent: Agent; runner: ReturnType<typeof runnerLabelFor> }[] = [];
  for (const execution of summary.executions) {
    const id = `${execution.agent}|${execution.engine}|${execution.profile.resolvedHash}`;
    if (!groups.has(id)) {
      const groupExecutions = summary.executions.filter((other) => `${other.agent}|${other.engine}|${other.profile.resolvedHash}` === id);
      groups.set(id, {
        agent: execution.agent,
        engine: execution.engine,
        profile: execution.profile,
        ...countWithHealed({ executions: groupExecutions, healedKeys }),
      });
      agents.push({ agent: execution.agent, runner: runnerLabelFor({ summary, agentExecution: execution }) });
    }
  }

  const capacity = model.capacity.status === "ok" ? model.capacity.value : null;
  const appliedSlots = appliedSlotLimitOf({ paths: model.paths });
  const uncalibrated = capacity === null || capacity.tiers.length === 0;
  const validatedSlots = uncalibrated && appliedSlots !== null ? appliedSlots : capacity?.validatedSlots ?? 1;
  const endedAtMs = Date.parse(terminal.endedAt);
  const peaks = model.resources.status === "ok" ? peaksFrom({ resources: model.resources.value, endedAtMs }) : { processes: 0, contexts: 0, pages: 0 };
  const steps = model.steps.status === "ok" ? model.steps.value : [];
  const testingAgents = new Set(steps.filter((step) => step.purpose === "test" && step.agent !== "runner").map((step) => step.agent));
  // P8-A: one retained `fix-<bugId>` worktree per bug (idempotent create), journaled as kind "fix"; one author each.
  const fixWorktrees = new Set(
    model.resources.status === "ok" ? model.resources.value.worktrees.filter((entry) => entry.kind === "fix").map((entry) => entry.path) : [],
  );

  const timings = timingsFor({ paths: model.paths, steps });
  const metrics: RunMetrics = {
    runId: model.record.config.runId,
    startedAt: model.record.config.startedAt,
    endedAt: terminal.endedAt,
    terminalState: terminal.state,
    terminalReason: terminal.reason,
    missingArtifacts,
    agents,
    executions: counts,
    breakdown: [...groups.values()],
    distinctLogicalScenarios: new Set(summary.executions.map((execution) => execution.scenarioId)).size,
    concurrency: {
      requested: model.record.config.requestedBrowserSlots,
      validated: validatedSlots,
      effective: Math.min(appliedSlots ?? capacity?.effectiveSlots ?? 1, model.record.config.requestedBrowserSlots, validatedSlots),
      peakProcesses: peaks.processes,
      peakContexts: peaks.contexts,
      peakPages: peaks.pages,
    },
    modelRoles: { testingRolesUsed: testingAgents.size, fixAuthorsUsed: fixWorktrees.size },
    confirmedBugs: summary.confirmed.length,
    flakyFailures: summary.flaky.length,
    inconclusiveRetries: summary.inconclusive.length,
    retiredTests: summary.retired.length,
    reprosFailedAsExpected: [...summary.reproByBug.values()].filter((repro) => repro.kind === "fails-as-expected").length,
    fixesVerified: summary.verifiedBugIds.length,
    cost: summary.cost,
    ...(timings === undefined ? {} : { timings }),
  };
  const parsed = RunMetricsSchema.safeParse(metrics);
  if (!parsed.success) {
    return { status: "failed", code: "metrics-invalid", message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") };
  }
  return { status: "ok", metrics: parsed.data };
}
