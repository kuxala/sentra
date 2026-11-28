import type { ReactNode } from "react";

export type MetricTone = "live" | "success" | "danger" | "warning";
export type MetricSize = "sm" | "md" | "lg";

export interface MetricStatProps {
  label: ReactNode;
  value: ReactNode;
  unit?: string;
  sub?: ReactNode;
  delta?: string;
  tone?: MetricTone;
  size?: MetricSize;
  className?: string;
}

const TONE_TEXT: Record<MetricTone, string> = {
  live: "text-signal",
  success: "text-success",
  danger: "text-danger",
  warning: "text-warning",
};

interface MetricSizeClasses {
  value: string;
  unit: string;
}

const SIZES: Record<MetricSize, MetricSizeClasses> = {
  sm: { value: "text-[18px]", unit: "text-[9px]" },
  md: { value: "text-[24px]", unit: "text-[12px]" },
  lg: { value: "text-[32px]", unit: "text-[16px]" },
};

export function MetricStat({ label, value, unit, sub, delta, tone, size = "md", className = "" }: MetricStatProps) {
  const sizeClasses = SIZES[size];
  const valueTone = tone ? TONE_TEXT[tone] : "text-primary";
  return (
    <div className={`flex min-w-0 flex-col gap-[7px] ${className}`}>
      <span className="font-mono text-2xs font-medium uppercase leading-none tracking-caps text-tertiary">{label}</span>
      <span className="flex items-baseline gap-1">
        <span className={`font-mono font-medium leading-none tracking-[-0.02em] tabular-nums ${sizeClasses.value} ${valueTone}`}>{value}</span>
        {unit ? <span className={`font-mono leading-none text-tertiary ${sizeClasses.unit}`}>{unit}</span> : null}
        {delta ? (
          <span className={`ml-1 font-mono text-xs font-medium leading-none ${delta.trim().startsWith("-") ? "text-danger" : "text-success"}`}>{delta}</span>
        ) : null}
      </span>
      {sub ? <span className="text-[11.5px] text-tertiary">{sub}</span> : null}
    </div>
  );
}
