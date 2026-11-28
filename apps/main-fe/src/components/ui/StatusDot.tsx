import type { CSSProperties } from "react";

export type StatusDotStatus = "live" | "success" | "warning" | "danger" | "info" | "idle" | "paused";

export interface StatusDotProps {
  status?: StatusDotStatus;
  /** Defaults to true for the live status. */
  pulse?: boolean;
  size?: number;
  /** Any CSS colour; overrides the status colour. */
  color?: string;
  className?: string;
}

const STATUS_COLORS: Record<StatusDotStatus, string> = {
  live: "bg-live text-live",
  success: "bg-success text-success",
  warning: "bg-warning text-warning",
  danger: "bg-danger text-danger",
  info: "bg-info text-info",
  idle: "bg-idle text-idle",
  paused: "bg-disabled text-disabled",
};

export function StatusDot({ status = "idle", pulse, size = 7, color, className = "" }: StatusDotProps) {
  const isPulsing = pulse === undefined ? status === "live" : pulse;
  const glow = status === "paused" ? "" : "shadow-[0_0_var(--dot-glow,6px)_currentColor]";
  const runtimeStyle: CSSProperties = color ? { width: size, height: size, color, background: color } : { width: size, height: size };
  return (
    <span
      aria-hidden="true"
      className={`inline-block flex-none rounded-full ${STATUS_COLORS[status]} ${glow} ${isPulsing ? "animate-pulse-dot" : ""} ${className}`}
      style={runtimeStyle}
    />
  );
}
