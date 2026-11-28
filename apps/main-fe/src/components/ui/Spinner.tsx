export interface SpinnerProps {
  /** Tailwind size utility, e.g. `size-3.5`. */
  sizeClass?: string;
  className?: string;
}

/** Indeterminate loader. Stands still under prefers-reduced-motion. */
export function Spinner({ sizeClass = "size-4", className = "" }: SpinnerProps) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className={`inline-block flex-none rounded-full border-2 border-strong-line border-t-signal motion-safe:animate-spin ${sizeClass} ${className}`}
    />
  );
}
