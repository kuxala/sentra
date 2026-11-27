import { raceEvents } from "../mocks";
import type { RaceEventSource } from "./eventSource";
import { createLiveSource } from "./liveSource";
import { createReplaySource } from "./replaySource";

export function createRaceEventSource(): RaceEventSource {
  const liveUrl: string | undefined = import.meta.env.VITE_RACE_EVENTS_URL;
  return liveUrl ? createLiveSource({ url: liveUrl }) : createReplaySource({ events: raceEvents });
}
