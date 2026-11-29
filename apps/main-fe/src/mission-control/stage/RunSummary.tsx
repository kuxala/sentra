import { motion } from "motion/react";
import { Button } from "../../components/ui/Button";
import { Icon } from "../../components/ui/Icon";
import { SeverityBadge } from "../../components/ui/SeverityBadge";
import { clock, findFinding } from "../sim";
import type { RunState } from "../stream/runState";
import { StartRunForm } from "./StartRunForm";

export interface RunSummaryProps {
  state: RunState;
  onOpenFindings: () => void;
}

/** Takes the stage once every agent has retired. */
export function RunSummary({ state, onOpenFindings }: RunSummaryProps) {
  const verified = state.findings.filter((finding) => finding.stage >= 4).length;
  const count = state.findings.length;
  // Healed checks are passed executions only; a healed click inside an execution that later failed is not a pass.
  const healed = state.agents.reduce((total, agent) => {
    const failed = state.findings.some((finding) => findFinding(finding.findingId).agentId === agent.agentId);
    return failed ? total : total + (agent.healed ?? 0);
  }, 0);
  const headline = state.meta.reportOnly
    ? `${count} failed ${count === 1 ? "check" : "checks"} · not triaged`
    : `${count} ${count === 1 ? "finding" : "findings"}, ${verified} fix verified`;
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.4, type: "spring", stiffness: 220, damping: 28 }}
      className="absolute inset-0 flex flex-col items-center justify-center gap-5 px-4 text-center"
    >
      <span className="font-mono text-xs tracking-caps text-tertiary uppercase">{state.meta.title} complete · {clock(state.time)}</span>
      <p className="text-3xl leading-tight font-semibold tracking-display text-primary">
        {headline}
      </p>
      {healed > 0 ? (
        <p className="m-0 inline-flex items-center gap-1.5 font-mono text-xs text-warning">
          <Icon name="sparkle" size={11} />
          {healed} {healed === 1 ? "check" : "checks"} healed by vision
        </p>
      ) : null}
      <div className="flex flex-wrap justify-center gap-1.5">
        {state.findings.map((runtime) => (
          <SeverityBadge key={runtime.findingId} level={findFinding(runtime.findingId).sev} untriaged={findFinding(runtime.findingId).untriaged} />
        ))}
      </div>
      <Button variant="secondary" iconRight="chevron-right" onClick={onOpenFindings}>
        Review findings
      </Button>
      <StartRunForm compact />
    </motion.div>
  );
}
