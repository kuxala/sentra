import { AnimatePresence, motion } from "motion/react";
import { Icon } from "../../components/ui/Icon";
import type { CssVars } from "../screens/cssVars";
import { agentColorVars } from "../screens/cssVars";
import { SimScreen } from "../screens/SimScreen";
import { findAgent, findFinding } from "../sim";
import type { RunState } from "../stream/runState";

export interface RetiredStripProps {
  agentIds: string[];
  state: RunState;
  onOpenAgent: (agentId: string) => void;
}

/** Finished agents, shrunk to thumbnails. Layout ids differ from the stage tiles on purpose: a tile is never rendered in both places, and sharing an id caused a ghost. */
export function RetiredStrip({ agentIds, state, onOpenAgent }: RetiredStripProps) {
  return (
    <AnimatePresence initial={false}>
      {agentIds.length ? (
        <motion.div
          key="strip"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 68, opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          className="flex min-w-0 max-w-full flex-none items-stretch gap-2.5 overflow-x-auto overflow-y-hidden"
        >
          <span className="flex w-[44px] flex-none flex-col justify-center font-mono text-2xs leading-tight text-tertiary uppercase tracking-caps">
            Done
            <span className="text-lg text-primary normal-case tracking-normal">{agentIds.length}</span>
          </span>
          {agentIds.map((agentId) => {
            const agent = findAgent(agentId);
            const verified = state.findings.some(
              (finding) => finding.stage >= 4 && findFinding(finding.findingId).agentId === agentId,
            );
            const style: CssVars = agentColorVars(agent.key);
            return (
              <motion.button
                key={agentId}
                type="button"
                layout
                layoutId={`strip-${agentId}`}
                transition={{ type: "spring", stiffness: 260, damping: 32 }}
                onClick={() => onOpenAgent(agentId)}
                style={style}
                className="flex min-w-[112px] max-w-[168px] flex-1 basis-0 cursor-pointer items-center gap-2.5 overflow-hidden rounded-md bg-panel p-1.5 text-left shadow-tile-ring hover:shadow-tile-ring-hover focus-visible:shadow-focus"
              >
                <span className="@container relative h-full w-[56px] flex-none overflow-hidden rounded-xs bg-screen">
                  <SimScreen agent={agent} time={state.time} />
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="font-mono text-2xs font-medium text-(--c)">{agent.id}</span>
                  <span className="truncate text-sm font-medium text-primary">{agent.name}</span>
                  <span className={`inline-flex items-center gap-1 text-2xs ${verified ? "text-success" : "text-tertiary"}`}>
                    <Icon name={verified ? "shield-check" : "check"} size={10} />
                    {verified ? "fix verified" : "finished"}
                  </span>
                </span>
              </motion.button>
            );
          })}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
