import type { CSSProperties } from "react";

export type ProgressTone = "live" | "success" | "warning" | "danger" | "neutral";

export interface ProgressSegment {
  value: number;
  tone?: ProgressTone;
  /** Any CSS colour, used when no tone is given. */
  color?: string;
  label?: string;
}

export interface ProgressBarProps {
  value?: number;
  tone?: ProgressTone;
  height?: number;
  indeterminate?: boolean;
  segments?: ProgressSegment[];
  className?: string;
}

interface ProgressToneClasses {
  fill: string;
  text: string;
}

const TONES: Record<ProgressTone, ProgressToneClasses> = {
  live: { fill: "bg-signal", text: "text-signal" },
  success: { fill: "bg-success", text: "text-success" },
  warning: { fill: "bg-warning", text: "text-warning" },
  danger: { fill: "bg-danger", text: "text-danger" },
  neutral: { fill: "bg-(--gray-10)", text: "text-(--gray-10)" },
};

export function ProgressBar({ value = 0, tone = "live", height = 3, indeterminate = false, segments, className = "" }: ProgressBarProps) {
  const trackStyle: CSSProperties = { height, borderRadius: height };

  if (segments && segments.length > 0) {
    const total = segments.reduce((sum, segment) => sum + segment.value, 0) || 1;
    return (
      <div className={`flex gap-0.5 overflow-hidden bg-subtle ${className}`} style={trackStyle}>
        {segments.map((segment, index) => {
          const segmentStyle: CSSProperties = { width: `${(segment.value / total) * 100}%` };
          if (!segment.tone && segment.color) segmentStyle.background = segment.color;
          const fill = segment.tone ? TONES[segment.tone].fill : segment.color ? "" : TONES.neutral.fill;
          return <div key={index} title={segment.label} className={`transition-[width] duration-360 ease-out-mc ${fill}`} style={segmentStyle} />;
        })}
      </div>
    );
  }

  const toneClasses = TONES[tone];
  const fillStyle: CSSProperties = { width: `${Math.max(0, Math.min(100, value))}%`, borderRadius: height };
  return (
    <div
      role="progressbar"
      aria-valuenow={indeterminate ? undefined : Math.round(value)}
      className={`relative overflow-hidden bg-subtle ${toneClasses.text} ${className}`}
      style={trackStyle}
    >
      {indeterminate ? (
        <div className="absolute inset-0 animate-shimmer bg-[linear-gradient(90deg,transparent_0%,currentColor_50%,transparent_100%)] bg-[length:200%_100%]" />
      ) : (
        <div className={`h-full transition-[width] duration-360 ease-out-mc ${toneClasses.fill}`} style={fillStyle} />
      )}
    </div>
  );
}
