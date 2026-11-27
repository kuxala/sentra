import { RaceEventSchema } from "@sentra/contracts";
import type { RaceEventHandlers, RaceEventSource } from "./eventSource";

interface CreateLiveSourceParams {
  url: string;
}

const RACE_ALREADY_RUNNING = 409;

/** Asks the race server for a new round. A round that is already running is joined, not an error. */
async function requestRound(startUrl: string): Promise<string | null> {
  try {
    const response = await fetch(startUrl, { method: "POST" });
    return response.ok || response.status === RACE_ALREADY_RUNNING
      ? null
      : `Race server refused start (${response.status})`;
  } catch {
    return "Cannot reach the race server";
  }
}

/** Starts a round on the race server, then reads its server-sent events; every message is parsed with the contract schema. */
export function createLiveSource({ url }: CreateLiveSourceParams): RaceEventSource {
  const startUrl = new URL("/start", url).toString();
  return {
    kind: "live",
    open: ({ onEvent, onError }) => {
      let stream: EventSource | null = null;
      let closed = false;
      void requestRound(startUrl).then((startError) => {
        if (closed) return;
        if (startError) {
          onError(startError);
          return;
        }
        stream = listen({ url, onEvent, onError });
      });
      return () => {
        closed = true;
        stream?.close();
      };
    },
  };
}

interface ListenParams extends RaceEventHandlers {
  url: string;
}

function listen({ url, onEvent, onError }: ListenParams): EventSource {
  const stream = new EventSource(url);
  stream.onmessage = (message: MessageEvent<string>) => {
    let json: unknown;
    try {
      json = JSON.parse(message.data);
    } catch {
      onError("Event stream sent invalid JSON");
      return;
    }
    const parsed = RaceEventSchema.safeParse(json);
    if (!parsed.success) {
      onError("Event stream sent an event that does not match the contract");
      return;
    }
    onEvent(parsed.data);
    if (parsed.data.type === "race_finished") stream.close();
  };
  stream.onerror = () => {
    if (stream.readyState === EventSource.CLOSED) onError("Event stream closed");
  };
  return stream;
}
