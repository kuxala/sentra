import type { IconName } from "./icons";
import { Icon } from "./Icon";

export interface LifecycleTrackProps {
  /** 0 to 4: discovered, reproduced, fix proposed, retested, verified. */
  stage?: number;
  compact?: boolean;
  failed?: boolean;
  timestamps?: string[];
  className?: string;
}

interface LifecycleStep {
  label: string;
  icon: IconName;
  text: string;
  solid: string;
  soft: string;
  ring: string;
  glow: string;
  gradientFrom: string;
  gradientTo: string;
}

const STEPS: LifecycleStep[] = [
  { label: "Discovered", icon: "bug", text: "text-life-discovered", solid: "bg-life-discovered", soft: "bg-life-discovered/16", ring: "ring-life-discovered", glow: "shadow-life-discovered/35", gradientFrom: "from-life-discovered", gradientTo: "to-life-discovered" },
  { label: "Reproduced", icon: "repeat", text: "text-life-reproduced", solid: "bg-life-reproduced", soft: "bg-life-reproduced/16", ring: "ring-life-reproduced", glow: "shadow-life-reproduced/35", gradientFrom: "from-life-reproduced", gradientTo: "to-life-reproduced" },
  { label: "Fix proposed", icon: "git-pull-request", text: "text-life-fix", solid: "bg-life-fix", soft: "bg-life-fix/16", ring: "ring-life-fix", glow: "shadow-life-fix/35", gradientFrom: "from-life-fix", gradientTo: "to-life-fix" },
  { label: "Retested", icon: "flask-conical", text: "text-life-retested", solid: "bg-life-retested", soft: "bg-life-retested/16", ring: "ring-life-retested", glow: "shadow-life-retested/35", gradientFrom: "from-life-retested", gradientTo: "to-life-retested" },
  { label: "Verified", icon: "shield-check", text: "text-life-verified", solid: "bg-life-verified", soft: "bg-life-verified/16", ring: "ring-life-verified", glow: "shadow-life-verified/35", gradientFrom: "from-life-verified", gradientTo: "to-life-verified" },
];

const LAST_STAGE = STEPS.length - 1;
const FALLBACK_STEP: LifecycleStep = STEPS[0] as LifecycleStep;

function stepAt(index: number): LifecycleStep {
  return STEPS[index] ?? FALLBACK_STEP;
}

export function LifecycleTrack({ stage = 0, compact = false, failed = false, timestamps = [], className = "" }: LifecycleTrackProps) {
  if (compact) {
    const current = stepAt(stage);
    return (
      <span title={current.label} className={`inline-flex gap-0.5 ${className}`}>
        {STEPS.map((step, index) => (
          <span key={step.label} className={`h-1 w-2.5 rounded-[1px] ${index <= stage ? current.solid : "bg-default"}`} />
        ))}
      </span>
    );
  }

  const allDone = stage === LAST_STAGE && !failed;
  return (
    <div className={`grid grid-cols-5 ${className}`}>
      {STEPS.map((step, index) => {
        const isDone = index < stage || (allDone && index === LAST_STAGE);
        const isCurrent = index === stage && !allDone;
        const isBad = failed && isCurrent;
        const circle = isDone
          ? `${step.solid} text-on-inverse`
          : isCurrent
            ? `${isBad ? "bg-danger/16 text-danger ring-danger" : `${step.soft} ${step.text} ${step.ring}`} ring-1 shadow-[0_0_14px_currentColor] ${step.glow}`
            : "bg-raised text-disabled inset-ring-1 inset-ring-default";
        const nextStep = STEPS[index + 1];
        return (
          <div key={step.label} className="flex min-w-0 flex-col gap-2">
            <div className="flex items-center">
              <span className={`inline-flex size-[26px] flex-none items-center justify-center rounded-full transition-all duration-360 ease-out-mc ${circle}`}>
                <Icon name={isDone ? "check" : isBad ? "x" : step.icon} size={13} />
              </span>
              {nextStep ? (
                <span
                  className={`mx-1.5 h-0.5 flex-1 rounded-[1px] transition-[background] duration-360 ${
                    index < stage ? `bg-linear-to-r ${step.gradientFrom} ${nextStep.gradientTo}` : "bg-default"
                  }`}
                />
              ) : null}
            </div>
            <div className="flex flex-col gap-[3px] pr-2">
              <span className={`font-sans text-sm font-medium leading-[1.2] ${isDone || isCurrent ? "text-primary" : "text-tertiary"}`}>{step.label}</span>
              <span className="min-h-[11px] font-mono text-[10.5px] leading-none text-tertiary">
                {timestamps[index] || (isCurrent ? (isBad ? "failed" : "in progress") : "")}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
