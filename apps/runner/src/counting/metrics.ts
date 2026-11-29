import { RunMetricsSchema } from "@sentra/contracts";
import type { Agent, ExecutionBreakdownRow, MissingArtifact, RunMetrics, RunResources } from "@sentra/contracts";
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
  const endedAtMs = Date.parse(terminal.endedAt);
  const peaks = model.resources.status === "ok" ? peaksFrom({ resources: model.resources.value, endedAtMs }) : { processes: 0, contexts: 0, pages: 0 };
  const steps = model.steps.status === "ok" ? model.steps.value : [];
  const testingAgents = new Set(steps.filter((step) => step.purpose === "test" && step.agent !== "runner").map((step) => step.agent));
  // P8-A: one retained `fix-<bugId>` worktree per bug (idempotent create), journaled as kind "fix"; one author each.
  const fixWorktrees = new Set(
    model.resources.status === "ok" ? model.resources.value.worktrees.filter((entry) => entry.kind === "fix").map((entry) => entry.path) : [],
  );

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
      // Missing measurements imply one slot (contract rule for capacity.json).
      validated: capacity?.validatedSlots ?? 1,
      effective: Math.min(capacity?.effectiveSlots ?? 1, model.record.config.requestedBrowserSlots),
      peakProcesses: peaks.processes,
      peakContexts: peaks.contexts,
      peakPages: peaks.pages,
    },
    modelRoles: { testingRolesUsed: testingAgents.size, fixAuthorsUsed: fixWorktrees.size },
    confirmedBugs: summary.confirmed.length,
    flakyFailures: summary.flaky.length,
    inconclusiveRetries: summary.inconclusive.length,
    reprosFailedAsExpected: [...summary.reproByBug.values()].filter((repro) => repro.kind === "fails-as-expected").length,
    fixesVerified: summary.verifiedBugIds.length,
    cost: summary.cost,
  };
  const parsed = RunMetricsSchema.safeParse(metrics);
  if (!parsed.success) {
    return { status: "failed", code: "metrics-invalid", message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") };
  }
  return { status: "ok", metrics: parsed.data };
}
