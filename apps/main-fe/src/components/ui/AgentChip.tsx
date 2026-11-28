import type { CSSProperties } from "react";
import type { AgentKey } from "../../mission-control/types";

export type AgentChipSize = "sm" | "md";

export interface AgentChipProps {
  agent?: AgentKey;
  id?: string;
  name?: string;
  showName?: boolean;
  size?: AgentChipSize;
  className?: string;
}

const AGENT_NAMES: Record<AgentKey, string> = {
  functional: "Functional",
  exploratory: "Exploratory",
  security: "Security",
  mobile: "Mobile",
  visual: "Visual",
  performance: "Performance",
  api: "API",
  chaos: "Chaos user",
  repro: "Reproduction",
  verify: "Verification",
};

type CssVars = CSSProperties & Record<`--${string}`, string>;

export function AgentChip({ agent = "functional", id, name, showName = true, size = "md", className = "" }: AgentChipProps) {
  const isSmall = size === "sm";
  const agentVars: CssVars = { "--agent": `var(--agent-${agent})` };
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-xs bg-raised inset-ring-1 inset-ring-subtle ${
        isSmall ? "h-[18px] px-[5px]" : "h-[22px] pl-1.5 pr-[7px]"
      } ${className}`}
      style={agentVars}
    >
      <span className="size-1.5 rounded-[1.5px] bg-(--agent)" />
      {id ? <span className="font-mono text-[10.5px] font-medium leading-none text-(--agent)">{id}</span> : null}
      {showName ? (
        <span className={`font-sans font-medium leading-none text-primary ${isSmall ? "text-xs" : "text-sm"}`}>{name || AGENT_NAMES[agent]}</span>
      ) : null}
    </span>
  );
}
