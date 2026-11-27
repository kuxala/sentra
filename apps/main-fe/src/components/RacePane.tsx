import { formatCost, formatElapsed } from "../race/format";
import type { SideState } from "../race/raceState";
import { BrowserView } from "./BrowserView";

interface RacePaneProps {
  side: SideState;
  cases: number;
  elapsedMs: number;
}

interface FigureProps {
  label: string;
  value: string;
}

function Figure({ label, value }: FigureProps) {
  return (
    <div>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="font-mono text-4xl font-semibold tabular-nums xl:text-5xl">{value}</dd>
    </div>
  );
}

export function RacePane({ side, cases, elapsedMs }: RacePaneProps) {
  const gridClass = side.latestByBrowser.length === 1 ? "grid-cols-1" : "grid-cols-2 sm:grid-cols-3";

  return (
    <section className="flex min-w-0 flex-col gap-5 p-4 sm:p-6">
      <h2 className="text-2xl font-semibold">{side.label}</h2>
      <dl className="grid grid-cols-[auto_1fr_1fr] items-end gap-x-6 gap-y-2 sm:gap-x-8">
        <div>
          <dt className="text-sm text-muted">
            right, of {side.clicks} {side.clicks === 1 ? "click" : "clicks"} (of {cases} cases)
          </dt>
          <dd className="font-mono text-7xl leading-none font-semibold tabular-nums xl:text-8xl">{side.hits}</dd>
        </div>
        <Figure label="elapsed" value={formatElapsed(elapsedMs)} />
        <Figure label="cost" value={formatCost(side.costUsd)} />
      </dl>
      <div className={`grid gap-3 ${gridClass}`}>
        {side.latestByBrowser.map((step, browser) => (
          <BrowserView key={browser} step={step} />
        ))}
      </div>
    </section>
  );
}
