import type { RunListItem, RunRecord } from "@sentra/contracts";

export function toRunListItem({ record }: { record: RunRecord }): RunListItem {
  const { state, config } = record;
  const ended = state.phase === "finished" || state.phase === "failed" || state.phase === "cancelled" || state.phase === "timed-out";
  return {
    runId: config.runId,
    name: config.name,
    appUrl: config.appUrl,
    phase: state.phase,
    startedAt: config.startedAt,
    updatedAt: record.updatedAt,
    endedState: ended ? state.phase : null,
  };
}
