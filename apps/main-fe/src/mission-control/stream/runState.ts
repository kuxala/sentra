import type { Frame, RunEvent, StreamMessage } from "./events";

export type AgentPhase = "provisioning" | "running" | "done";

export interface AgentRuntime {
  agentId: string;
  phase: AgentPhase;
  /** -1 until the first step. */
  stepIndex: number;
  action: string | null;
  frame: Frame;
  /** Steps of this execution that passed only after vision healing. Absent for simulated and old runs. */
  healed?: number;
}

export interface FindingRuntime {
  findingId: string;
  /** Highest lifecycle stage reached. */
  stage: number;
  /** When each stage was reached, by stage index. */
  stageTimes: number[];
}

/** What the run bar and the empty stage say about where the run comes from. */
export interface RunMeta {
  /** Breadcrumb after the product name's project crumb. */
  title: string;
  /** Local app host. Null when it means nothing to the viewer (hosted runs): the crumb is omitted. */
  project: string | null;
  /** True when the run had no triage or fix stage (report-only), so "fix verified" counts do not apply. */
  reportOnly: boolean;
  /** True for the offline simulation: its coverage and cost figures are fabricated, and the UI says so. */
  simulated: boolean;
  /** Shown on the stage while no agent exists yet. */
  idleMessage: string;
  /** False when nothing is progressing (no runs yet, API error): the stage shows the message without a spinner. Default true. */
  idleBusy?: boolean;
}

export interface RunState {
  meta: RunMeta;
  time: number;
  finished: boolean;
  /** Live run with no end marker and no step activity for a while: it will not finish on its own. */
  stalled: boolean;
  /**
   * Real runs: browsers running at once (live, or at the replay position) or, once finished, the run's peak.
   * Absent for the simulation, whose running agents are counted instead.
   */
  concurrentBrowsers?: number;
  /** Agents in provisioning order. */
  agents: AgentRuntime[];
  /** Findings in discovery order. */
  findings: FindingRuntime[];
  /** Run events received so far, newest first. */
  log: RunEvent[];
}

export const SIMULATED_RUN_META: RunMeta = {
  title: "Run #482",
  project: "acme/storefront",
  reportOnly: false,
  simulated: true,
  idleMessage: "Provisioning virtual computers…",
};

export const INITIAL_RUN_STATE: RunState = { meta: SIMULATED_RUN_META, time: 0, finished: false, stalled: false, agents: [], findings: [], log: [] };

const LOG_LIMIT = 60;

function updateAgent(state: RunState, agentId: string, change: Partial<AgentRuntime>): AgentRuntime[] {
  return state.agents.map((agent) => (agent.agentId === agentId ? { ...agent, ...change } : agent));
}

function applyEvent(state: RunState, event: RunEvent): RunState {
  const log = [event, ...state.log].slice(0, LOG_LIMIT);
  switch (event.type) {
    case "agent_provisioning":
      return {
        ...state,
        log,
        agents: [...state.agents, { agentId: event.agentId, phase: "provisioning", stepIndex: -1, action: null, frame: { kind: "simulated" } }],
      };
    case "agent_started":
      return { ...state, log, agents: updateAgent(state, event.agentId, { phase: "running" }) };
    case "agent_step":
      return { ...state, log, agents: updateAgent(state, event.agentId, { stepIndex: event.stepIndex, action: event.action, frame: event.frame }) };
    case "agent_finished":
      return { ...state, log, agents: updateAgent(state, event.agentId, { phase: "done" }) };
    case "finding_stage": {
      const existing = state.findings.find((finding) => finding.findingId === event.findingId);
      if (!existing) {
        return { ...state, log, findings: [...state.findings, { findingId: event.findingId, stage: event.stage, stageTimes: [event.at] }] };
      }
      const stageTimes = [...existing.stageTimes];
      stageTimes[event.stage] = event.at;
      return {
        ...state,
        log,
        findings: state.findings.map((finding) =>
          finding.findingId === event.findingId ? { ...finding, stage: Math.max(finding.stage, event.stage), stageTimes } : finding,
        ),
      };
    }
    case "run_finished":
      return { ...state, log, finished: true };
  }
}

export function runReducer(state: RunState, message: StreamMessage): RunState {
  if (message.type === "reset") return INITIAL_RUN_STATE;
  if (message.type === "clock") return { ...state, time: message.at };
  return { ...applyEvent(state, message), time: Math.max(state.time, message.at) };
}
