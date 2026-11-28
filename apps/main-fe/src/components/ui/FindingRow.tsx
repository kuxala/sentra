import type { CSSProperties, KeyboardEvent, MouseEventHandler } from "react";
import type { AgentKey, Severity } from "../../mission-control/types";
import { Icon } from "./Icon";
import { LifecycleTrack } from "./LifecycleTrack";
import { SeverityBadge } from "./SeverityBadge";

export interface FindingRowProps {
  id: string;
  title: string;
  severity?: Severity;
  agent?: AgentKey;
  agentId: string;
  stage?: number;
  location?: string;
  selected?: boolean;
  isNew?: boolean;
  onClick?: MouseEventHandler<HTMLDivElement>;
  className?: string;
}

type CssVars = CSSProperties & Record<`--${string}`, string>;

export function FindingRow({
  id,
  title,
  severity = "medium",
  agent = "functional",
  agentId,
  stage = 0,
  location,
  selected = false,
  isNew = false,
  onClick,
  className = "",
}: FindingRowProps) {
  const agentVars: CssVars = { "--agent": `var(--agent-${agent})` };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.currentTarget.click();
    }
  };
  return (
    <div
      onClick={onClick}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? handleKeyDown : undefined}
      className={`grid min-h-10 grid-cols-[8px_52px_minmax(0,1fr)_auto_auto_14px] items-center gap-x-2.5 border-b border-subtle px-3 py-1.5 outline-none transition-colors duration-140 focus-visible:shadow-focus ${
        selected ? "bg-active" : "bg-transparent hover:bg-hover"
      } ${onClick ? "cursor-pointer" : "cursor-default"} ${isNew ? "animate-fade-up" : ""} ${className}`}
    >
      <SeverityBadge level={severity} compact />
      <span className="font-mono text-xs leading-none text-tertiary">{id}</span>
      <span className="flex min-w-0 flex-col gap-[3px]">
        <span className="overflow-hidden text-ellipsis whitespace-nowrap text-[12.5px] font-medium text-primary">{title}</span>
        {location ? <span className="overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[10.5px] leading-none text-tertiary">{location}</span> : null}
      </span>
      <span className="font-mono text-[10.5px] font-medium leading-none text-(--agent)" style={agentVars}>
        {agentId}
      </span>
      <LifecycleTrack stage={stage} compact />
      <Icon name="chevron-right" size={13} className="text-tertiary" />
    </div>
  );
}
