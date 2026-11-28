import { motion } from "motion/react";
import { Button } from "../../components/ui/Button";
import { SeverityBadge } from "../../components/ui/SeverityBadge";
import { clock, findFinding } from "../sim";
import type { RunState } from "../stream/runState";

export interface RunSummaryProps {
  state: RunState;
  onOpenFindings: () => void;
}

/** Takes the stage once every agent has retired. */
export function RunSummary({ state, onOpenFindings }: RunSummaryProps) {
  const verified = state.findings.filter((finding) => finding.stage >= 4).length;
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.4, type: "spring", stiffness: 220, damping: 28 }}
      className="absolute inset-0 flex flex-col items-center justify-center gap-5 px-4 text-center"
    >
      <span className="font-mono text-xs tracking-caps text-tertiary uppercase">{state.meta.title} complete · {clock(state.time)}</span>
      <p className="text-3xl leading-tight font-semibold tracking-display text-primary">
        {state.findings.length} findings, {verified} fix verified
      </p>
      <div className="flex flex-wrap justify-center gap-1.5">
        {state.findings.map((runtime) => (
          <SeverityBadge key={runtime.findingId} level={findFinding(runtime.findingId).sev} />
        ))}
      </div>
      <Button variant="secondary" iconRight="chevron-right" onClick={onOpenFindings}>
        Review findings
      </Button>
    </motion.div>
  );
}
