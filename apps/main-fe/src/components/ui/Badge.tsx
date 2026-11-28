import type { ReactNode } from "react";
import { Icon } from "./Icon";
import type { IconName } from "./icons";

export type BadgeTone = "neutral" | "live" | "success" | "warning" | "danger" | "info" | "violet" | "orange";
export type BadgeVariant = "soft" | "outline";

export interface BadgeProps {
  tone?: BadgeTone;
  variant?: BadgeVariant;
  dot?: boolean;
  icon?: IconName;
  mono?: boolean;
  children?: ReactNode;
  className?: string;
}

interface BadgeToneClasses {
  text: string;
  soft: string;
}

const TONES: Record<BadgeTone, BadgeToneClasses> = {
  neutral: { text: "text-secondary", soft: "bg-secondary/12" },
  live: { text: "text-signal", soft: "bg-signal-soft" },
  success: { text: "text-success", soft: "bg-success-soft" },
  warning: { text: "text-warning", soft: "bg-warning-soft" },
  danger: { text: "text-danger", soft: "bg-danger-soft" },
  info: { text: "text-info", soft: "bg-info-soft" },
  violet: { text: "text-violet", soft: "bg-violet-soft" },
  orange: { text: "text-orange", soft: "bg-orange-soft" },
};

export function Badge({ tone = "neutral", variant = "soft", dot = false, icon, mono = false, children, className = "" }: BadgeProps) {
  const toneClasses = TONES[tone];
  const font = mono ? "font-mono text-[10.5px] tracking-[.02em]" : "font-sans text-xs";
  const surface = variant === "soft" ? toneClasses.soft : "bg-transparent inset-ring-1 inset-ring-current";
  return (
    <span
      className={`inline-flex h-5 items-center gap-[5px] whitespace-nowrap rounded-xs px-[7px] font-medium leading-none ${font} ${toneClasses.text} ${surface} ${className}`}
    >
      {dot ? <span className="size-1.5 rounded-full bg-current" /> : null}
      {icon ? <Icon name={icon} size={11} /> : null}
      {children}
    </span>
  );
}
