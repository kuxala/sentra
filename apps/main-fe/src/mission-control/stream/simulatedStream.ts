import { AGENTS, END, FINDINGS } from "../sim";
import type { RunEvent, RunStream, StreamListener, StreamMessage } from "./events";

/** Seconds a VM spends provisioning before its agent starts. */
export const PROVISIONING_SECONDS = 1.2;
const TICK_MS = 100;

/** Every event of the simulated run, in time order. */
function buildTimeline(): RunEvent[] {
  const timeline: RunEvent[] = [];
  AGENTS.forEach((agent) => {
    const step = agent.dur / agent.actions.length;
    timeline.push({ type: "agent_provisioning", at: Math.max(0, agent.start - PROVISIONING_SECONDS), agentId: agent.id });
    timeline.push({ type: "agent_started", at: agent.start, agentId: agent.id });
    agent.actions.forEach((action, stepIndex) =>
      timeline.push({ type: "agent_step", at: agent.start + stepIndex * step, agentId: agent.id, stepIndex, action, frame: { kind: "simulated" } }),
    );
    // Agents still working when the run ends are stopped with it.
    timeline.push({ type: "agent_finished", at: Math.min(END, agent.start + agent.dur), agentId: agent.id });
  });
  FINDINGS.forEach((finding) =>
    finding.stages.forEach((at, stage) => timeline.push({ type: "finding_stage", at, findingId: finding.id, stage })),
  );
  timeline.push({ type: "run_finished", at: END });
  return timeline.sort((a, b) => a.at - b.at);
}

export interface SimulatedRunStream extends RunStream {
  play(): void;
  pause(): void;
  /** Replays every event up to `time`, then continues from there. */
  seek(time: number): void;
  isPlaying(): boolean;
}

/** Drives the demo: emits the simulated run in real time (1 demo-second per second). */
export function createSimulatedRunStream(): SimulatedRunStream {
  const timeline = buildTimeline();
  const listeners = new Set<StreamListener>();
  let time = 0;
  let cursor = 0;
  let playing = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const emit = (message: StreamMessage) => listeners.forEach((listener) => listener(message));

  const advanceTo = (target: number) => {
    time = Math.min(END, target);
    while (cursor < timeline.length) {
      const next = timeline[cursor];
      if (!next || next.at > time) break;
      emit(next);
      cursor += 1;
    }
    emit({ type: "clock", at: time });
    if (time >= END) stop();
  };

  const stop = () => {
    playing = false;
    if (timer) clearInterval(timer);
    timer = null;
  };

  const play = () => {
    if (playing || time >= END) return;
    playing = true;
    let last = performance.now();
    timer = setInterval(() => {
      const now = performance.now();
      advanceTo(time + (now - last) / 1000);
      last = now;
    }, TICK_MS);
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    play,
    pause: stop,
    seek(target) {
      const wasPlaying = playing || time >= END;
      stop();
      cursor = 0;
      emit({ type: "reset" });
      advanceTo(Math.max(0, target));
      if (wasPlaying) play();
    },
    isPlaying: () => playing,
  };
}
