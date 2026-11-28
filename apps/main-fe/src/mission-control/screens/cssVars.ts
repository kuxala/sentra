import type { CSSProperties } from "react";

/** Inline style that also carries custom properties, e.g. `{ "--c": "var(--agent-security)" }`. */
export type CssVars = CSSProperties & Record<`--${string}`, string>;

export function agentColorVars(agent: string): CssVars {
  return { "--c": `var(--agent-${agent})` };
}
