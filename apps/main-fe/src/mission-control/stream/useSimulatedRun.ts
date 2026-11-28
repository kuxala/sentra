import { useEffect, useReducer, useState } from "react";
import { INITIAL_RUN_STATE, runReducer } from "./runState";
import type { RunState } from "./runState";
import { createSimulatedRunStream } from "./simulatedStream";
import type { SimulatedRunStream } from "./simulatedStream";

export interface SimulatedRun {
  state: RunState;
  playing: boolean;
  togglePlaying: () => void;
  restart: () => void;
}

/** Subscribes to the simulated stream while `enabled`. Offline fallback only: real runs come from the API. */
export function useSimulatedRun({ enabled }: { enabled: boolean }): SimulatedRun {
  const [stream] = useState<SimulatedRunStream>(createSimulatedRunStream);
  const [state, dispatch] = useReducer(runReducer, INITIAL_RUN_STATE);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const unsubscribe = stream.subscribe(dispatch);
    stream.seek(0);
    stream.play();
    setPlaying(true);
    return () => {
      stream.pause();
      unsubscribe();
      setPlaying(false);
    };
  }, [stream, enabled]);

  useEffect(() => {
    if (state.finished) setPlaying(false);
  }, [state.finished]);

  const togglePlaying = () => {
    if (stream.isPlaying()) stream.pause();
    else stream.play();
    setPlaying(stream.isPlaying());
  };

  const restart = () => {
    stream.seek(0);
    stream.play();
    setPlaying(true);
  };

  return { state, playing, togglePlaying, restart };
}
