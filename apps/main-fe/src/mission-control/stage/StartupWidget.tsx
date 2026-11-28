import { motion, useReducedMotion } from "motion/react";
import { Spinner } from "../../components/ui/Spinner";

const SKELETON_TILES = 4;

export interface StartupWidgetProps {
  /** Current phase, e.g. "Calibrating browsers…". */
  label: string;
  /** False for states that are not progressing (no runs yet, API error): the label shows without a spinner or shimmer. */
  busy: boolean;
}

/** Shown in place of the grid until the planned executions exist: shimmering tiles of the real tiles' shape, a spinner and the phase. */
export function StartupWidget({ label, busy }: StartupWidgetProps) {
  const reduceMotion = useReducedMotion();
  const still = reduceMotion || !busy;
  return (
    <div className="absolute inset-0 flex flex-col gap-4">
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-4 gap-3 sm:grid-cols-2 sm:grid-rows-2" aria-hidden="true">
        {Array.from({ length: SKELETON_TILES }, (_, index) => (
          <motion.div
            key={index}
            initial={{ opacity: 0.35 }}
            animate={still ? { opacity: 0.5 } : { opacity: [0.35, 0.75, 0.35] }}
            transition={still ? { duration: 0 } : { duration: 1.6, repeat: Infinity, ease: "easeInOut", delay: index * 0.2 }}
            className="min-h-0 min-w-0 rounded-lg bg-panel shadow-tile-ring"
          />
        ))}
      </div>
      <p className="flex flex-none items-center justify-center gap-2.5 pb-1 font-mono text-sm text-secondary" role="status" aria-live="polite">
        {busy ? <Spinner sizeClass="size-3.5" /> : null}
        {label}
      </p>
    </div>
  );
}
