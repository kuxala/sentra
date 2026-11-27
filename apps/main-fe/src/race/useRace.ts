import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { RaceEventSource } from "./eventSource";
import { initialRaceState, raceReducer } from "./raceState";
import type { RaceState } from "./raceState";

interface UseRaceParams {
  source: RaceEventSource;
}

export interface RaceView {
  state: RaceState;
  /** Milliseconds since the race started; frozen once it finishes. */
  clockMs: number;
  start: () => void;
  restart: () => void;
}

const CLOCK_TICK_MS = 50;

export function useRace({ source }: UseRaceParams): RaceView {
  const [state, dispatch] = useReducer(raceReducer, initialRaceState);
  const [tickMs, setTickMs] = useState(0);
  const closeStream = useRef<(() => void) | null>(null);
  const startedAt = useRef(0);

  const stop = useCallback(() => {
    closeStream.current?.();
    closeStream.current = null;
  }, []);

  const start = useCallback(() => {
    stop();
    dispatch({ type: "reset" });
    setTickMs(0);
    closeStream.current = source.open({
      onEvent: (event) => {
        // `at` is ms since the race started, so a backlog delivered all at once still yields the right start time.
        const startEstimate = performance.now() - event.at;
        startedAt.current = event.type === "race_started" ? startEstimate : Math.min(startedAt.current, startEstimate);
        dispatch({ type: "event", event });
      },
      onError: (message) => {
        stop();
        dispatch({ type: "error", message });
      },
    });
  }, [source, stop]);

  useEffect(() => stop, [stop]);

  const isRunning = state.status === "running";
  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(() => setTickMs(performance.now() - startedAt.current), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [isRunning]);

  const clockMs = state.status === "finished" ? state.finishedAtMs : tickMs;
  return { state, clockMs, start, restart: start };
}
