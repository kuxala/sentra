import { findFinding } from "../sim";
import type { RunState } from "../stream/runState";

/** Seconds a discovered bug keeps the stage before the next queued one takes over. */
export const FOCUS_HOLD_SECONDS = 6;
/** Seconds a verified finding's agent stays on stage (showing the verdict) before it retires. */
export const RETIRE_DELAY_SECONDS = 2;
const VERIFIED_STAGE = 4;
/** Most big tiles on the stage at once (a focused tile counts once). */
export const MAX_STAGE_TILES = 9;

export type StageFocus =
  | { kind: "finding"; agentId: string; findingId: string; until: number }
  | { kind: "pinned"; agentId: string };

export interface StageLayout {
  /** On the stage, provisioning order. */
  active: string[];
  /** Finished, in the strip, retirement order. */
  retired: string[];
  focus: StageFocus | null;
}

interface FocusSlot {
  agentId: string;
  findingId: string;
  from: number;
  until: number;
}

/** Discovered bugs take the stage one at a time, in discovery order. Pure in time, so replays match. */
function focusSchedule(state: RunState): FocusSlot[] {
  const slots: FocusSlot[] = [];
  let free = 0;
  state.findings.forEach((runtime) => {
    const discoveredAt = runtime.stageTimes[0];
    if (discoveredAt === undefined) return;
    const from = Math.max(discoveredAt, free);
    free = from + FOCUS_HOLD_SECONDS;
    slots.push({ agentId: findFinding(runtime.findingId).agentId, findingId: runtime.findingId, from, until: free });
  });
  return slots;
}

function retiredAt(state: RunState, agentId: string): number | null {
  const agent = state.agents.find((runtime) => runtime.agentId === agentId);
  if (agent?.phase === "done") return 0;
  const verifiedTimes = state.findings
    .filter((runtime) => findFinding(runtime.findingId).agentId === agentId && runtime.stage >= VERIFIED_STAGE)
    .map((runtime) => (runtime.stageTimes[VERIFIED_STAGE] ?? 0) + RETIRE_DELAY_SECONDS);
  const latest = verifiedTimes.length ? Math.max(...verifiedTimes) : null;
  return latest !== null && state.time >= latest ? latest : null;
}

export interface StageLayoutOptions {
  state: RunState;
  pinnedAgentId: string | null;
}

interface CapLiveStageParams {
  state: RunState;
  /** Every started or queued execution, in plan order. */
  everyone: string[];
  focusAgentId: string | null;
}

/**
 * Keeps at most MAX_STAGE_TILES big tiles. Priority: the focused tile, running, failed finished, queued, then passed finished
 * (later in the plan first, as the closest stand-in for most recently finished). Finished tiles that do not fit go to the
 * Done strip, oldest first; queued ones that do not fit wait out of sight. The kept tiles stay in plan order so none jumps cell.
 */
function capLiveStage({ state, everyone, focusAgentId }: CapLiveStageParams): Pick<StageLayout, "active" | "retired"> {
  if (everyone.length <= MAX_STAGE_TILES) return { active: everyone, retired: [] };
  const runtimeOf = new Map(state.agents.map((agent) => [agent.agentId, agent]));
  const failed = new Set(state.findings.map((finding) => findFinding(finding.findingId).agentId));
  const phaseOf = (agentId: string) => runtimeOf.get(agentId)?.phase ?? "provisioning";
  const rankOf = (agentId: string): number => {
    if (agentId === focusAgentId) return 0;
    if (phaseOf(agentId) === "running") return 1;
    if (phaseOf(agentId) === "done") return failed.has(agentId) ? 2 : 4;
    return 3;
  };
  const prioritized = everyone
    .map((agentId, index) => ({ agentId, index, rank: rankOf(agentId) }))
    .sort((a, b) => a.rank - b.rank || (a.rank === 4 ? b.index - a.index : a.index - b.index));
  const kept = new Set(prioritized.slice(0, MAX_STAGE_TILES).map((entry) => entry.agentId));
  return {
    active: everyone.filter((agentId) => kept.has(agentId)),
    retired: everyone.filter((agentId) => !kept.has(agentId) && phaseOf(agentId) === "done"),
  };
}

export function computeStageLayout({ state, pinnedAgentId }: StageLayoutOptions): StageLayout {
  // While the run is in progress every started execution stays on the stage (finished ones show PASS or FAIL); they retire to the strip at the end.
  if (!state.finished && !state.meta.simulated) {
    const everyone = state.agents.map((agent) => agent.agentId);
    const focusedByPin = pinnedAgentId !== null && everyone.includes(pinnedAgentId);
    const slot = focusedByPin ? undefined : focusSchedule(state).find((entry) => state.time >= entry.from && state.time < entry.until);
    const focus: StageFocus | null = focusedByPin
      ? { kind: "pinned", agentId: pinnedAgentId }
      : slot && everyone.includes(slot.agentId)
        ? { kind: "finding", agentId: slot.agentId, findingId: slot.findingId, until: slot.until }
        : null;
    return { ...capLiveStage({ state, everyone, focusAgentId: focus?.agentId ?? null }), focus };
  }
  const retirements = state.agents
    .map((agent) => ({ agentId: agent.agentId, at: retiredAt(state, agent.agentId) }))
    .filter((entry): entry is { agentId: string; at: number } => entry.at !== null)
    .sort((a, b) => a.at - b.at);
  const retired = retirements.map((entry) => entry.agentId);
  const active = state.agents.map((agent) => agent.agentId).filter((agentId) => !retired.includes(agentId));

  let focus: StageFocus | null = null;
  if (pinnedAgentId && active.includes(pinnedAgentId)) {
    focus = { kind: "pinned", agentId: pinnedAgentId };
  } else if (!state.finished) {
    const slot = focusSchedule(state).find((entry) => state.time >= entry.from && state.time < entry.until);
    if (slot && active.includes(slot.agentId)) focus = { kind: "finding", agentId: slot.agentId, findingId: slot.findingId, until: slot.until };
  }
  return { active, retired, focus };
}

export interface GridShape {
  columns: number;
  rows: number;
}

export interface GridShapeOptions {
  count: number;
  hasFocus: boolean;
  width: number;
  height: number;
}

/** Tile width / height that reads well for a window with header and footer. */
const TILE_ASPECT = 1.45;

/** Picks the column count that gives the largest tiles. A focused tile spans 2×2 cells. */
export function computeGridShape({ count, hasFocus, width, height }: GridShapeOptions): GridShape {
  if (count <= 1) return { columns: 1, rows: 1 };
  const cells = hasFocus ? count + 3 : count;
  let best: GridShape = { columns: 1, rows: cells };
  let bestSize = 0;
  for (let columns = hasFocus ? 2 : 1; columns <= 6; columns += 1) {
    const rows = Math.max(hasFocus ? 2 : 1, Math.ceil(cells / columns));
    const cellWidth = width / columns;
    const cellHeight = height / rows;
    const size = Math.min(cellWidth, cellHeight * TILE_ASPECT);
    if (size > bestSize) {
      bestSize = size;
      best = { columns, rows };
    }
  }
  return best;
}
