import type { Severity } from "../../mission-control/types";

export interface SeverityBadgeProps {
  level?: Severity;
  /** Failed check with no triage: neutral "Untriaged" label instead of a severity. */
  untriaged?: boolean;
  compact?: boolean;
  className?: string;
}

interface SeverityClasses {
  label: string;
  text: string;
  soft: string;
  solid: string;
}

const SEVERITIES: Record<Severity, SeverityClasses> = {
  critical: { label: "Critical", text: "text-sev-critical", soft: "bg-sev-critical/14", solid: "bg-sev-critical" },
  high: { label: "High", text: "text-sev-high", soft: "bg-sev-high/14", solid: "bg-sev-high" },
  medium: { label: "Medium", text: "text-sev-medium", soft: "bg-sev-medium/14", solid: "bg-sev-medium" },
  low: { label: "Low", text: "text-sev-low", soft: "bg-sev-low/14", solid: "bg-sev-low" },
  info: { label: "Info", text: "text-sev-info", soft: "bg-sev-info/14", solid: "bg-sev-info" },
};

const UNTRIAGED: SeverityClasses = { label: "Untriaged", text: "text-tertiary", soft: "bg-sunken", solid: "bg-tertiary" };

export function SeverityBadge({ level = "medium", untriaged = false, compact = false, className = "" }: SeverityBadgeProps) {
  const classes = untriaged ? UNTRIAGED : SEVERITIES[level];
  if (compact) {
    return <span title={classes.label} className={`inline-block size-2 flex-none rounded-[2px] ${classes.solid} ${className}`} />;
  }
  return (
    <span
      className={`inline-flex h-5 items-center gap-[5px] whitespace-nowrap rounded-xs px-[7px] font-mono text-2xs font-semibold uppercase leading-none tracking-[.07em] ${classes.soft} ${classes.text} ${className}`}
    >
      <span className="size-1.5 rounded-[1.5px] bg-current" />
      {classes.label}
    </span>
  );
}
