import type { RaceStepEvent } from "@sentra/contracts";

interface BrowserViewProps {
  step: RaceStepEvent | null;
}

const MARKER_RADIUS_SHARE = 0.03;
const MARKER_STROKE_SHARE = 0.01;

function verdictLabel(step: RaceStepEvent): string {
  if (step.click === null) return "no answer";
  return step.hit ? "right" : "wrong";
}

export function BrowserView({ step }: BrowserViewProps) {
  if (step === null) {
    return (
      <figure className="flex flex-col gap-1.5">
        <div className="flex aspect-16/10 items-center justify-center border-t-4 border-border bg-surface text-sm text-muted">
          waiting
        </div>
        <figcaption className="truncate text-sm text-muted">&nbsp;</figcaption>
      </figure>
    );
  }

  const { width, height } = step.viewport;
  const verdictBorder = step.hit ? "border-success" : "border-danger";
  const verdictText = step.hit ? "text-success" : "text-danger";
  const markerClass = step.hit ? "stroke-success fill-success/30" : "stroke-danger fill-danger/30";

  return (
    <figure className="flex flex-col gap-1.5">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${step.instruction}: ${verdictLabel(step)}`}
        className={`aspect-16/10 w-full border-t-4 bg-surface ${verdictBorder}`}
      >
        <image href={step.screenshot} width={width} height={height} />
        {step.click !== null && (
          <circle
            cx={step.click.x}
            cy={step.click.y}
            r={width * MARKER_RADIUS_SHARE}
            strokeWidth={width * MARKER_STROKE_SHARE}
            className={markerClass}
          />
        )}
      </svg>
      <figcaption className="flex items-baseline gap-2 text-sm">
        <span className={`shrink-0 font-semibold uppercase ${verdictText}`}>{verdictLabel(step)}</span>
        <span className="truncate text-muted" title={step.instruction}>
          {step.instruction}
        </span>
      </figcaption>
    </figure>
  );
}
