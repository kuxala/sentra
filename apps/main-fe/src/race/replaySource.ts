import type { RaceEvent } from "@sentra/contracts";
import type { RaceEventSource } from "./eventSource";

interface CreateReplaySourceParams {
  events: RaceEvent[];
}

/** Emits each recorded event once its `at` time (ms since start) has passed. */
export function createReplaySource({ events }: CreateReplaySourceParams): RaceEventSource {
  return {
    kind: "replay",
    open: ({ onEvent }) => {
      const timers = events.map((event) => setTimeout(() => onEvent(event), event.at));
      return () => timers.forEach((timer) => clearTimeout(timer));
    },
  };
}
