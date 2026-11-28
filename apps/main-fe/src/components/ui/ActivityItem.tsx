import type { CSSProperties, KeyboardEvent, MouseEventHandler, ReactNode } from "react";
import type { ActivityKind, AgentKey } from "../../mission-control/types";
import { Icon } from "./Icon";
import type { IconName } from "./icons";

export type ActivityItemKind = ActivityKind | "thought";

export interface ActivityItemProps {
  time: string;
  agent?: AgentKey;
  agentId: string;
  kind?: ActivityItemKind;
  children?: ReactNode;
  detail?: string | null;
  isNew?: boolean;
  onClick?: MouseEventHandler<HTMLDivElement>;
  className?: string;
}

interface ActivityKindStyle {
  icon: IconName;
  text: string;
}

const KINDS: Record<ActivityItemKind, ActivityKindStyle> = {
  action: { icon: "mouse-pointer-click", text: "text-tertiary" },
  nav: { icon: "navigation", text: "text-tertiary" },
  request: { icon: "arrow-left-right", text: "text-tertiary" },
  finding: { icon: "bug", text: "text-danger" },
  repro: { icon: "repeat", text: "text-orange" },
  fix: { icon: "git-pull-request", text: "text-violet" },
  verify: { icon: "shield-check", text: "text-success" },
  thought: { icon: "sparkle", text: "text-tertiary" },
  start: { icon: "play", text: "text-signal" },
};

type CssVars = CSSProperties & Record<`--${string}`, string>;

export function ActivityItem({ time, agent = "functional", agentId, kind = "action", children, detail, isNew = false, onClick, className = "" }: ActivityItemProps) {
  const kindStyle = KINDS[kind];
  const isStrong = kind === "finding" || kind === "verify" || kind === "fix";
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
      className={`grid grid-cols-[52px_36px_14px_minmax(0,1fr)] items-start gap-x-1.5 px-3 py-1.5 outline-none focus-visible:shadow-focus ${
        onClick ? "cursor-pointer" : "cursor-default"
      } ${isNew ? "animate-fade-up" : ""} ${className}`}
    >
      <span className="font-mono text-[10.5px] leading-4 tabular-nums text-tertiary">{time}</span>
      <span className="font-mono text-[10.5px] font-medium leading-4 text-(--agent)" style={agentVars}>
        {agentId}
      </span>
      <Icon name={kindStyle.icon} size={12} className={`mt-0.5 ${kindStyle.text}`} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className={`text-sm leading-4 ${isStrong ? "font-medium text-primary" : "text-secondary"}`}>{children}</span>
        {detail ? <span className="overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[10.5px] leading-[1.4] text-tertiary">{detail}</span> : null}
      </span>
    </div>
  );
}
