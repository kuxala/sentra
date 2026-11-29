import { useMemo } from "react";
import { INITIAL_RUN_STATE } from "./runState";
import type { RunMeta, RunState } from "./runState";
import { installRegistry, installSimulatedRegistry } from "./registry";
import { useLiveRun } from "./useLiveRun";
import { useSimulatedRun } from "./useSimulatedRun";

export interface DashboardRun {
  state: RunState;
  playing: boolean;
  togglePlaying: () => void;
  restart: () => void;
  /** Changes when the dashboard switches to a different run or source, so views can drop stale selections. */
  sourceKey: string;
}

function emptyState(meta: Partial<RunMeta>): RunState {
  return {
    ...INITIAL_RUN_STATE,
    meta: { title: "No run", project: "sentra", reportOnly: false, simulated: false, idleMessage: "", ...meta },
  };
}

/**
 * Default run source: the latest run from the API. Falls back to the built-in simulation only while the API is
 * unreachable, and says so (`meta.simulated`).
 */
export function useDashboardRun(): DashboardRun {
  const live = useLiveRun();
  const simulated = useSimulatedRun({ enabled: live.connection.kind === "offline" });
  const { connection, snapshot } = live;

  return useMemo<DashboardRun>(() => {
    if (connection.kind === "offline") {
      installSimulatedRegistry();
      return { state: simulated.state, playing: simulated.playing, togglePlaying: simulated.togglePlaying, restart: simulated.restart, sourceKey: "simulated" };
    }
    const idle = { playing: false, togglePlaying: live.togglePlaying, restart: live.restart };
    if (connection.kind === "loading") {
      installRegistry({ agents: [], findings: [] });
      return { ...idle, state: emptyState({ title: "Connecting", idleMessage: "Connecting to the Sentra API…" }), sourceKey: "loading" };
    }
    if (connection.kind === "waiting") {
      installRegistry({ agents: [], findings: [] });
      return { ...idle, state: emptyState({ title: "No runs yet", idleMessage: "No runs yet. Run npm test to start one.", idleBusy: false }), sourceKey: "waiting" };
    }
    if (connection.kind === "error") {
      installRegistry({ agents: [], findings: [] });
      return { ...idle, state: emptyState({ title: "API error", idleMessage: connection.message, idleBusy: false }), sourceKey: "error" };
    }
    if (!snapshot) {
      installRegistry({ agents: [], findings: [] });
      return { ...idle, state: emptyState({ title: "Loading run", idleMessage: "Loading the run…" }), sourceKey: connection.runId };
    }
    installRegistry({ agents: snapshot.agents, findings: snapshot.findings });
    return { state: snapshot.state, playing: live.playing, togglePlaying: live.togglePlaying, restart: live.restart, sourceKey: connection.runId };
  }, [connection, snapshot, live.playing, live.togglePlaying, live.restart, simulated.state, simulated.playing, simulated.togglePlaying, simulated.restart]);
}
