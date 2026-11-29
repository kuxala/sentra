import { motion, useReducedMotion } from "motion/react";
import { DEFAULT_BOOT_SLOTS } from "../stream/runState";
import type { CssVars } from "../screens/cssVars";
import { Spinner } from "../../components/ui/Spinner";
import { StageStatusLabel } from "./StageStatusLabel";

export interface StartupWidgetProps {
  /** Current phase, e.g. "Calibrating browsers…". */
  label: string;
  /** False for states that are not progressing (no runs yet, API error): the label shows without a spinner or shimmer. */
  busy: boolean;
  /** Browser slots the run is opening. Set only while starting: each tile then names its browser. */
  slots?: number;
}

/** Tile columns that keep the skeleton tiles at a readable size for any slot count. */
function bootColumns(slots: number): number {
  if (slots <= 1) return 1;
  if (slots <= 4) return 2;
  return slots <= 9 ? 3 : 4;
}

/** Shown in place of the grid until the planned executions exist: shimmering tiles of the real tiles' shape, a spinner and the phase. */
export function StartupWidget({ label, busy, slots }: StartupWidgetProps) {
  const reduceMotion = useReducedMotion();
  const still = reduceMotion || !busy;
  const booting = slots !== undefined && busy;
  const count = booting ? slots : DEFAULT_BOOT_SLOTS;
  const columns = bootColumns(count);
  const gridStyle: CssVars = { "--boot-columns": `repeat(${columns}, minmax(0, 1fr))` };
  return (
    <div className="absolute inset-0 flex flex-col gap-4">
      <div
        className="grid min-h-0 flex-1 auto-rows-fr grid-cols-1 gap-3 sm:grid-cols-(--boot-columns)"
        style={gridStyle}
        aria-hidden="true"
      >
        {Array.from({ length: count }, (_, index) => (
          <motion.div
            key={index}
            initial={{ opacity: 0.35 }}
            animate={still ? { opacity: 0.5 } : { opacity: [0.35, 0.75, 0.35] }}
            transition={still ? { duration: 0 } : { duration: 1.6, repeat: Infinity, ease: "easeInOut", delay: index * 0.2 }}
            className="flex min-h-0 min-w-0 items-center justify-center rounded-lg bg-panel p-3 shadow-tile-ring"
          >
            {booting ? (
              <span className="font-mono text-2xs text-tertiary">
                Starting browser {index + 1}/{count}…
              </span>
            ) : null}
          </motion.div>
        ))}
      </div>
      <StageStatusLabel label={label} busy={busy} />
    </div>
  );
}
