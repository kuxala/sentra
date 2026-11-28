import { LayoutGroup, motion } from "motion/react";
import type { CssVars } from "../screens/cssVars";
import type { RunState } from "../stream/runState";
import { RetiredStrip } from "./RetiredStrip";
import { RunSummary } from "./RunSummary";
import { computeGridShape } from "./stageLayout";
import type { StageLayout } from "./stageLayout";
import { StageTile } from "./StageTile";
import { useElementSize } from "./useElementSize";

export interface StageProps {
  state: RunState;
  layout: StageLayout;
  onToggleFocus: (agentId: string) => void;
  onOpenAgent: (agentId: string) => void;
  onOpenFinding: (findingId: string) => void;
  onOpenFindings: () => void;
}

/** The virtual computers. Tiles appear as VMs are provisioned, a bug takes the stage, finished agents retire to the strip. */
export function Stage({ state, layout, onToggleFocus, onOpenAgent, onOpenFinding, onOpenFindings }: StageProps) {
  const { ref, size } = useElementSize<HTMLDivElement>();
  const focusId = layout.focus?.agentId ?? null;
  const ordered = focusId ? [focusId, ...layout.active.filter((agentId) => agentId !== focusId)] : layout.active;
  const shape = computeGridShape({ count: ordered.length, hasFocus: focusId !== null, width: size.width, height: size.height });
  const gridStyle: CssVars = {
    "--columns": `repeat(${shape.columns}, minmax(0, 1fr))`,
    "--rows": `repeat(${shape.rows}, minmax(0, 1fr))`,
  };

  return (
    <LayoutGroup>
      <section className="flex min-h-0 flex-1 flex-col gap-3 p-3" aria-label="Virtual computers">
        <div ref={ref} className="relative min-h-0 flex-1">
          {ordered.length === 0 ? (
            state.finished ? (
              <RunSummary state={state} onOpenFindings={onOpenFindings} />
            ) : (
              <motion.p
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="absolute inset-0 flex items-center justify-center font-mono text-sm text-tertiary"
              >
                Provisioning virtual computers…
              </motion.p>
            )
          ) : (
            <div className="grid h-full grid-cols-(--columns) grid-rows-(--rows) gap-3" style={gridStyle}>
              {ordered.map((agentId) => {
                const runtime = state.agents.find((agent) => agent.agentId === agentId);
                if (!runtime) return null;
                return (
                  <StageTile
                    key={agentId}
                    runtime={runtime}
                    time={state.time}
                    focus={layout.focus}
                    findings={state.findings}
                    onToggleFocus={() => onToggleFocus(agentId)}
                    onOpenAgent={() => onOpenAgent(agentId)}
                    onOpenFinding={onOpenFinding}
                  />
                );
              })}
            </div>
          )}
        </div>
        <RetiredStrip agentIds={layout.retired} state={state} onOpenAgent={onOpenAgent} />
      </section>
    </LayoutGroup>
  );
}
