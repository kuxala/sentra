import { RacePane } from "./components/RacePane";
import { createRaceEventSource } from "./race/createRaceEventSource";
import { useRace } from "./race/useRace";

const raceSource = createRaceEventSource();

const buttonClass =
  "rounded-card border border-border px-5 py-2 text-base font-medium disabled:opacity-40 enabled:hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

export function App() {
  const { state, clockMs, start, restart } = useRace({ source: raceSource });

  return (
    <main className="mx-auto flex min-h-dvh max-w-[120rem] flex-col">
      <header className="flex items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-6">
        <h1 className="text-xl font-semibold">Click race</h1>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={start}
            disabled={state.status !== "idle"}
            className={`${buttonClass} bg-primary text-primary-foreground`}
          >
            Start
          </button>
          <button type="button" onClick={restart} disabled={state.status === "idle"} className={buttonClass}>
            Restart
          </button>
        </div>
      </header>

      {state.status === "error" && (
        <p role="alert" className="border-b border-border px-4 py-3 text-danger sm:px-6">
          {state.message}
        </p>
      )}

      <div className="grid flex-1 content-start divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        {state.status === "idle" || state.status === "error" ? (
          <p className="p-6 text-muted lg:col-span-2">Press Start to run the race.</p>
        ) : (
          state.sides.map((side) => (
            <RacePane
              key={side.side}
              side={side}
              cases={state.cases}
              elapsedMs={side.finishedAtMs ?? clockMs}
            />
          ))
        )}
      </div>

      {raceSource.kind === "replay" && (
        <footer className="border-t border-border px-4 py-2 text-xs text-muted sm:px-6">
          Recorded run. Local model timing from an L40S GPU.
        </footer>
      )}
    </main>
  );
}
