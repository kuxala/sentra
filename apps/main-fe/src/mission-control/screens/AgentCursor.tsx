import { motion } from "motion/react";
import type { AgentKey } from "../types";
import { agentColorVars } from "./cssVars";
import type { CssVars } from "./cssVars";

export interface AgentCursorProps {
  /** Pixels as a number, or any CSS length. */
  x?: number | string;
  y?: number | string;
  agent?: AgentKey;
  label?: string;
  clicking?: boolean;
  touch?: boolean;
  /** Puts the label on the left of the pointer. */
  flip?: boolean;
  /** Replaces the default stacking (`z-5`); use the important form, e.g. `z-6!`. */
  className?: string;
}

interface TagPositionOptions {
  touch: boolean;
  flip: boolean;
}

function tagPosition({ touch, flip }: TagPositionOptions): string {
  if (touch) return flip ? "top-[1.1em] right-[1.1em]" : "top-[1.1em] left-[1.1em]";
  return flip ? "top-[15px] right-[12px]" : "top-[15px] left-[12px]";
}

interface Wander {
  x: number[];
  y: number[];
  duration: number;
}

/** A small idle drift, different per agent, so each pointer moves on its own between steps. */
function wanderFor(agent: AgentKey): Wander {
  const seed = [...agent].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const amplitude = 3 + (seed % 4);
  const sign = seed % 2 ? 1 : -1;
  return {
    x: [0, amplitude * sign, -amplitude * 0.6 * sign, amplitude * 0.4 * sign, 0],
    y: [0, -amplitude * 0.5, amplitude * 0.8, -amplitude * 0.3, 0],
    duration: 3.2 + (seed % 7) * 0.45,
  };
}

/** The agent's pointer. Outlined so it stays readable on the light app pages in both themes. */
export function AgentCursor({ x = 0, y = 0, agent = "functional", label, clicking = false, touch = false, flip = false, className = "" }: AgentCursorProps) {
  const rootStyle: CssVars = { ...agentColorVars(agent), left: x, top: y };
  const wander = wanderFor(agent);
  const ringSize = touch ? "-left-[1.1em] -top-[1.1em] size-[2.2em]" : "-left-[7px] -top-[7px] size-[14px]";
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute z-5 transition-[left,top] duration-700 ease-[cubic-bezier(.65,0,.35,1)] ${className}`}
      style={rootStyle}
    >
      <motion.div
        className="relative"
        animate={{ x: wander.x, y: wander.y }}
        transition={{ duration: wander.duration, repeat: Infinity, ease: "easeInOut" }}
      >
      {touch ? (
        <span className="absolute -top-[.8em] -left-[.8em] size-[1.6em] rounded-full bg-(--c) opacity-50 shadow-touch-ring" />
      ) : (
        <svg width="16" height="16" viewBox="0 0 16 16" className="absolute -top-px -left-px overflow-visible drop-shadow-cursor">
          <path
            d="M1.5 1.5 L1.5 13.2 L4.6 10.3 L6.9 15 L9 14 L6.8 9.5 L11 9.5 Z"
            className="fill-(--c) stroke-cursor-outline"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
        </svg>
      )}
      {clicking ? (
        <span className={`absolute rounded-full border-[1.5px] border-(--c) text-(--c) animate-[mc-pulse_.6s_cubic-bezier(.2,.8,.2,1)] ${ringSize}`} />
      ) : null}
      {label ? (
        <span
          className={`absolute whitespace-nowrap rounded-[3px] bg-(--c) px-[5px] py-[2px] font-mono text-[10px] leading-[1.2] font-semibold text-cursor-ink shadow-cursor-tag ${tagPosition({ touch, flip })}`}
        >
          {label}
        </span>
      ) : null}
      </motion.div>
    </div>
  );
}
