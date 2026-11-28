import { AnimatePresence, motion } from "motion/react";
import { ActivityItem } from "../../components/ui/ActivityItem";
import type { ActivityItemKind } from "../../components/ui/ActivityItem";
import { FindingRow } from "../../components/ui/FindingRow";
import { IconButton } from "../../components/ui/IconButton";
import { AGENTS, clock, findAgent, findFinding } from "../sim";
import type { RunEvent } from "../stream/events";
import type { RunState } from "../stream/runState";
import type { AgentKey } from "../types";

export interface RunDrawerProps {
  open: boolean;
  state: RunState;
  onClose: () => void;
  onOpenFinding: (findingId: string) => void;
}

interface ActivityEntry {
  key: string;
  at: number;
  agent: AgentKey;
  agentId: string;
  kind: ActivityItemKind;
  text: string;
  detail: string | null;
  findingId: string | null;
}

const STAGE_VERBS = ["Found", "Reproduced", "Proposed a fix for", "Retested", "Verified"];

function stepKind(action: string): ActivityItemKind {
  if (/^(GET|POST|PATCH|PUT|DELETE)\b/.test(action)) return "request";
  if (action.startsWith("open")) return "nav";
  return "action";
}

/** Turns a run event into a feed row. Provisioning and the run end are not shown. */
function toActivity(event: RunEvent): ActivityEntry | null {
  switch (event.type) {
    case "agent_started": {
      const agent = findAgent(event.agentId);
      return { key: `${agent.id}-start`, at: event.at, agent: agent.key, agentId: agent.id, kind: "start", text: "Virtual computer started", detail: agent.url, findingId: null };
    }
    case "agent_step": {
      const agent = findAgent(event.agentId);
      return { key: `${agent.id}-step-${event.stepIndex}`, at: event.at, agent: agent.key, agentId: agent.id, kind: stepKind(event.action), text: event.action, detail: null, findingId: null };
    }
    case "finding_stage": {
      const finding = findFinding(event.findingId);
      const byFinder = event.stage === 0;
      const helperId = event.stage < 3 ? "A-09" : "A-10";
      // Live runs have no reproduction or verification agents: those stages credit the finder's execution.
      const agentId = byFinder || !AGENTS.some((agent) => agent.id === helperId) ? finding.agentId : helperId;
      const kind: ActivityItemKind = byFinder ? "finding" : event.stage === 1 ? "repro" : event.stage === 2 ? "fix" : "verify";
      const text = byFinder ? `Found: ${finding.title}` : `${STAGE_VERBS[event.stage] ?? "Updated"} ${finding.id}`;
      return { key: `${finding.id}-stage-${event.stage}`, at: event.at, agent: findAgent(agentId).key, agentId, kind, text, detail: byFinder ? finding.location : null, findingId: finding.id };
    }
    default:
      return null;
  }
}

/** Findings and the activity feed, off-canvas so the stage keeps the screen. */
export function RunDrawer({ open, state, onClose, onOpenFinding }: RunDrawerProps) {
  const findings = [...state.findings].reverse();
  const activity = state.log.map(toActivity).filter((entry): entry is ActivityEntry => entry !== null);

  return (
    <AnimatePresence>
      {open ? (
        <motion.aside
          key="drawer"
          initial={{ x: "100%" }}
          animate={{ x: 0 }}
          exit={{ x: "100%" }}
          transition={{ type: "spring", stiffness: 340, damping: 36 }}
          className="absolute top-0 right-0 bottom-0 z-30 flex w-[min(400px,100%)] flex-col border-l border-subtle bg-panel shadow-lg"
          aria-label="Findings and activity"
        >
          <header className="flex h-[44px] flex-none items-center gap-2 border-b border-subtle pr-2 pl-4">
            <span className="text-md font-semibold">Findings</span>
            <span className="font-mono text-xs text-tertiary">{findings.length}</span>
            <span className="flex-1" />
            <IconButton icon="x" label="Close panel" onClick={onClose} />
          </header>
          <div className="max-h-[45%] flex-none overflow-auto">
            {findings.length ? (
              findings.map((runtime) => {
                const finding = findFinding(runtime.findingId);
                return (
                  <FindingRow
                    key={finding.id}
                    id={finding.id}
                    title={finding.title}
                    severity={finding.sev}
                    agent={finding.agent}
                    agentId={finding.agentId}
                    stage={runtime.stage}
                    location={finding.location}
                    onClick={() => onOpenFinding(finding.id)}
                  />
                );
              })
            ) : (
              <p className="p-4 text-sm text-tertiary">No findings yet. They appear here and on the stage as agents report them.</p>
            )}
          </div>
          <div className="flex h-[40px] flex-none items-center gap-2 border-y border-subtle px-4">
            <span className="text-md font-semibold">Activity</span>
            <span className="font-mono text-xs text-tertiary">{activity.length}</span>
          </div>
          <div className="min-h-0 flex-1 overflow-auto py-1">
            <AnimatePresence initial={false}>
              {activity.map((entry) => {
                const findingId = entry.findingId;
                return (
                <motion.div
                  key={entry.key}
                  layout="position"
                  initial={{ opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25 }}
                >
                  <ActivityItem
                    time={clock(entry.at)}
                    agent={entry.agent}
                    agentId={entry.agentId}
                    kind={entry.kind}
                    detail={entry.detail}
                    onClick={findingId ? () => onOpenFinding(findingId) : undefined}
                  >
                    {entry.text}
                  </ActivityItem>
                </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}
