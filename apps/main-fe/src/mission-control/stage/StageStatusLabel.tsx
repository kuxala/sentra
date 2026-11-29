import { Spinner } from "../../components/ui/Spinner";

export interface StageStatusLabelProps {
  /** What the run is doing, e.g. "Mapping example.com: 12 pages found". */
  label: string;
  /** False for idle states: no spinner. */
  busy: boolean;
}

/** The phase line under the stage placeholder, shared by the boot skeleton and the map grid. */
export function StageStatusLabel({ label, busy }: StageStatusLabelProps) {
  return (
    <p className="flex flex-none items-center justify-center gap-2.5 pb-1 font-mono text-sm text-secondary" role="status" aria-live="polite">
      {busy ? <Spinner sizeClass="size-3.5" /> : null}
      {label}
    </p>
  );
}
