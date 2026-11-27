import type { RaceEvent, RaceStepEvent } from "@sentra/contracts";

export interface SideState {
  side: RaceStepEvent["side"];
  label: string;
  clicks: number;
  hits: number;
  costUsd: number;
  /** Race time of the last click once the side has answered every case; null while it is still working. */
  finishedAtMs: number | null;
  latestByBrowser: (RaceStepEvent | null)[];
}

export type RaceState =
  | { status: "idle" }
  | { status: "running"; cases: number; sides: SideState[] }
  | { status: "finished"; cases: number; sides: SideState[]; finishedAtMs: number }
  | { status: "error"; message: string };

export type RaceAction =
  | { type: "event"; event: RaceEvent }
  | { type: "error"; message: string }
  | { type: "reset" };

export const initialRaceState: RaceState = { status: "idle" };

interface ApplyStepParams {
  sides: SideState[];
  step: RaceStepEvent;
  cases: number;
}

function applyStep({ sides, step, cases }: ApplyStepParams): SideState[] {
  return sides.map((side) => {
    if (side.side !== step.side) return side;
    const clicks = side.clicks + 1;
    const latestByBrowser = side.latestByBrowser.slice();
    latestByBrowser[step.browser] = step;
    return {
      ...side,
      clicks,
      hits: side.hits + (step.hit ? 1 : 0),
      costUsd: side.costUsd + step.costUsd,
      finishedAtMs: clicks >= cases ? step.at : null,
      latestByBrowser,
    };
  });
}

export function raceReducer(state: RaceState, action: RaceAction): RaceState {
  if (action.type === "reset") return initialRaceState;
  if (action.type === "error") return { status: "error", message: action.message };

  const { event } = action;
  if (event.type === "race_started") {
    return {
      status: "running",
      cases: event.cases,
      sides: event.sides.map((side) => ({
        side: side.side,
        label: side.label,
        clicks: 0,
        hits: 0,
        costUsd: 0,
        finishedAtMs: null,
        latestByBrowser: Array.from({ length: side.browsers }, () => null),
      })),
    };
  }
  if (state.status !== "running") return state;
  if (event.type === "step") {
    return { ...state, sides: applyStep({ sides: state.sides, step: event, cases: state.cases }) };
  }
  return { status: "finished", cases: state.cases, sides: state.sides, finishedAtMs: event.at };
}
