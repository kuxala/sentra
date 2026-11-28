import type { RunDetail, RunEvent, RunListItem, StepLogEntry } from "@sentra/contracts";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import { fetchRunDetail, fetchRunList, subscribeRunEvents } from "../../api/client";
import { buildLiveRun } from "./liveRun";
import type { LiveRunSnapshot } from "./liveRun";

const LIST_POLL_MS = 1000;
const CLOCK_TICK_MS = 250;
/** Quiet time after the last step event before the run detail is fetched again. */
const DETAIL_REFRESH_MS = 300;
const DETAIL_SAFETY_REFRESH_MS = 500;
/** How long the event stream stays open after the run ended, so the last lines still arrive. */
const STREAM_LINGER_MS = 3000;

/** Where the dashboard stands with the API. `offline` means it was never reachable: the caller may simulate. */
export type LiveConnection =
  | { kind: "loading" }
  | { kind: "waiting" }
  | { kind: "live"; runId: string }
  | { kind: "offline" }
  | { kind: "error"; message: string };

interface RunSelection {
  item: RunListItem;
  detail: RunDetail | null;
  /** Step entries by `seq`. */
  stepsBySeq: Map<number, StepLogEntry>;
  /** Bumped by restart to re-fetch and re-subscribe from the first event. */
  reloadKey: number;
}

type SelectionAction =
  /** Newest run of the list: starts a fresh selection when it is a different run, else refreshes the record. */
  | { type: "newest"; item: RunListItem }
  /** Record pushed by the event stream. */
  | { type: "item"; item: RunListItem }
  | { type: "detail"; detail: RunDetail }
  | { type: "step"; event: RunEvent }
  | { type: "reload" };

function reduceSelection(state: RunSelection | null, action: SelectionAction): RunSelection | null {
  switch (action.type) {
    case "newest":
      return state && state.item.runId === action.item.runId
        ? { ...state, item: action.item }
        : { item: action.item, detail: null, stepsBySeq: new Map(), reloadKey: 0 };
    case "item":
      return state && state.item.runId === action.item.runId ? { ...state, item: action.item } : state;
    case "detail":
      return state && state.item.runId === action.detail.record.config.runId ? { ...state, detail: action.detail } : state;
    case "step": {
      if (!state || state.item.runId !== action.event.entry.runId || state.stepsBySeq.has(action.event.seq)) return state;
      const stepsBySeq = new Map(state.stepsBySeq);
      stepsBySeq.set(action.event.seq, action.event.entry);
      return { ...state, stepsBySeq };
    }
    case "reload":
      return state ? { ...state, detail: null, stepsBySeq: new Map(), reloadKey: state.reloadKey + 1 } : state;
  }
}

/** Where the view sits on the run's timeline. Live follows the run; replay re-plays from the start at real speed. */
type Playback =
  | { kind: "live" }
  | { kind: "replay"; startedWallMs: number }
  | { kind: "paused"; frozenMs: number; resumeAs: "live" | "replay" };

interface RunPlayback {
  runId: string | null;
  playback: Playback;
}

export interface LiveRun {
  connection: LiveConnection;
  snapshot: LiveRunSnapshot | null;
  playing: boolean;
  togglePlaying: () => void;
  /** Reloads the run from the API and replays it from its start. */
  restart: () => void;
}

function newestRun(items: RunListItem[]): RunListItem | null {
  let newest: RunListItem | null = null;
  for (const item of items) {
    if (!newest || Date.parse(item.startedAt) > Date.parse(newest.startedAt)) newest = item;
  }
  return newest;
}

function lastStepMs(steps: StepLogEntry[]): number {
  const last = steps[steps.length - 1];
  return last ? Date.parse(last.timestamp) : 0;
}

interface PositionParams {
  playback: Playback;
  item: RunListItem;
  detail: RunDetail | null;
  steps: StepLogEntry[];
  wallMs: number;
}

/** Where the live edge is: now for an active run, its end for a finished one. */
function liveEdgeMs({ item, detail, steps, wallMs }: Omit<PositionParams, "playback">): number {
  if (item.endedState === null) return Math.max(wallMs, lastStepMs(steps));
  const state = detail?.record.state;
  const endedAt = Date.parse(state && "endedAt" in state ? state.endedAt : item.updatedAt);
  return Math.max(endedAt, lastStepMs(steps));
}

function viewPositionMs(params: PositionParams): number {
  const { playback, item } = params;
  if (playback.kind === "paused") return playback.frozenMs;
  const edge = liveEdgeMs(params);
  if (playback.kind === "live") return edge;
  return Math.min(Date.parse(item.startedAt) + (params.wallMs - playback.startedWallMs), edge);
}

/** Latest run from the API: polls the run list, loads the run's detail and follows its step stream. */
export function useLiveRun(): LiveRun {
  const [connection, setConnection] = useState<LiveConnection>({ kind: "loading" });
  const [selection, dispatch] = useReducer(reduceSelection, null);
  const [playbackState, setPlaybackState] = useState<RunPlayback>({ runId: null, playback: { kind: "live" } });
  const [wallMs, setWallMs] = useState(() => Date.now());
  const [detailTick, setDetailTick] = useState(0);

  const runId = selection?.item.runId ?? null;
  // Playback belongs to one run: a different (newer) run always opens at its live edge, a finished one at its end state.
  const playback: Playback = playbackState.runId === runId ? playbackState.playback : { kind: "live" };
  const setPlayback = useCallback(
    (next: Playback) => setPlaybackState({ runId, playback: next }),
    [runId],
  );
  const updatedAt = selection?.item.updatedAt ?? null;
  const ended = selection ? selection.item.endedState !== null : false;
  const reloadKey = selection?.reloadKey ?? 0;

  // Run list: the newest run wins, so a fresh `npm test` replaces the one on screen.
  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      const result = await fetchRunList();
      if (cancelled) return;
      if (result.kind === "unreachable") {
        // After a run was shown, a blip keeps it on screen; the stream and the next poll recover on their own.
        setConnection((current) => (current.kind === "live" ? current : { kind: "offline" }));
        return;
      }
      if (result.kind === "invalid") {
        setConnection({ kind: "error", message: result.message });
        return;
      }
      const newest = newestRun(result.data);
      if (!newest) {
        setConnection({ kind: "waiting" });
        return;
      }
      setConnection({ kind: "live", runId: newest.runId });
      dispatch({ type: "newest", item: newest });
    };
    void poll();
    const timer = setInterval(() => void poll(), LIST_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  // Run detail follows the event stream: a burst of step events triggers one refetch shortly after. Files the stream does
  // not announce (plan.json, findings.md, opened browsers) are picked up by a slow safety refresh while the run is active.
  const stepCount = selection?.stepsBySeq.size ?? 0;
  useEffect(() => {
    if (!runId || ended || stepCount === 0) return;
    const timer = setTimeout(() => setDetailTick((tick) => tick + 1), DETAIL_REFRESH_MS);
    return () => clearTimeout(timer);
  }, [runId, ended, stepCount]);
  useEffect(() => {
    if (!runId || ended) return;
    const poll = setInterval(() => setDetailTick((tick) => tick + 1), DETAIL_SAFETY_REFRESH_MS);
    return () => clearInterval(poll);
  }, [runId, ended]);

  // Run detail: refetch when the record changes or the stream moved.
  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    void fetchRunDetail(runId).then((result) => {
      if (cancelled) return;
      if (result.kind === "ok") dispatch({ type: "detail", detail: result.data });
      else if (result.kind === "invalid") setConnection({ kind: "error", message: result.message });
    });
    return () => {
      cancelled = true;
    };
  }, [runId, updatedAt, reloadKey, detailTick]);

  // Step stream. Kept open a little after the run ends.
  useEffect(() => {
    if (!runId) return;
    let close: (() => void) | null = subscribeRunEvents({
      runId,
      handlers: {
        onStep: (event) => dispatch({ type: "step", event }),
        onRunChanged: (item) => dispatch({ type: "item", item }),
        onInvalid: (message) => setConnection({ kind: "error", message }),
      },
    });
    const linger = ended
      ? setTimeout(() => {
          close?.();
          close = null;
        }, STREAM_LINGER_MS)
      : null;
    return () => {
      if (linger) clearTimeout(linger);
      close?.();
    };
  }, [runId, reloadKey, ended]);

  const active = connection.kind === "live" && playback.kind !== "paused" && (!ended || playback.kind === "replay");
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setWallMs(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [active]);

  const steps = useMemo(
    () => (selection ? [...selection.stepsBySeq.entries()].sort(([a], [b]) => a - b).map(([, entry]) => entry) : []),
    [selection?.stepsBySeq],
  );

  const positionMs = selection
    ? viewPositionMs({ playback, item: selection.item, detail: selection.detail, steps, wallMs })
    : 0;

  const snapshot = useMemo(
    () => (selection ? buildLiveRun({ item: selection.item, detail: selection.detail, steps, untilMs: positionMs }) : null),
    [selection?.item, selection?.detail, steps, positionMs],
  );

  const togglePlaying = useCallback(() => {
    if (!selection) return;
    const now = Date.now();
    setWallMs(now);
    if (playback.kind === "paused") {
      setPlayback(
        playback.resumeAs === "live"
          ? { kind: "live" }
          : { kind: "replay", startedWallMs: now - (playback.frozenMs - Date.parse(selection.item.startedAt)) },
      );
    } else {
      setPlayback({ kind: "paused", frozenMs: positionMs, resumeAs: playback.kind });
    }
  }, [playback, positionMs, selection, setPlayback]);

  const restart = useCallback(() => {
    const now = Date.now();
    setWallMs(now);
    dispatch({ type: "reload" });
    setPlayback({ kind: "replay", startedWallMs: now });
  }, [setPlayback]);

  const finished = snapshot?.state.finished ?? false;
  const playing = playback.kind !== "paused" && !finished;
  return { connection, snapshot, playing, togglePlaying, restart };
}
