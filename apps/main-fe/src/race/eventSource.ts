import type { RaceEvent } from "@sentra/contracts";

export interface RaceEventHandlers {
  onEvent: (event: RaceEvent) => void;
  onError: (message: string) => void;
}

/** Where race events come from. `open` starts a fresh stream and returns a function that stops it. */
export interface RaceEventSource {
  kind: "replay" | "live";
  open: (handlers: RaceEventHandlers) => () => void;
}
