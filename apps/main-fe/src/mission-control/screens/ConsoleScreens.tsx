import type { Agent } from "../types";
import { agentColorVars } from "./cssVars";
import type { CssVars } from "./cssVars";
import { CONSOLE_CLASS } from "./screenStyles";
import type { ScreenProps } from "./screenTypes";

const BOOT_CLASS =
  "absolute inset-0 flex flex-col items-center justify-center gap-[1em] overflow-hidden bg-console-black px-[1em] text-center font-mono text-console-dim";

export interface ScrBootProps {
  agent: Agent;
  time: number;
}

/** Shown while an agent is queued: a VM booting. */
export function ScrBoot({ agent, time }: ScrBootProps) {
  const progress = Math.max(0, Math.min(1, 1 - (agent.start - time) / 1.5));
  const started = time > 0.2 && agent.start - time < 3;
  const fillStyle: CssVars = { width: `${progress * 100}%` };
  return (
    <div className={BOOT_CLASS}>
      <span className="text-[1em]">{started ? `booting vm-${agent.id.slice(2)} · ${agent.platform.version}` : "queued · waits for findings"}</span>
      {started ? (
        <span className="h-[2px] w-[40%] bg-console-track">
          <span className="block h-full bg-console-accent" style={fillStyle} />
        </span>
      ) : null}
    </div>
  );
}

function logLineColor(line: string): string {
  if (line.includes("!") || line.includes("✗")) return "text-danger";
  if (line.includes("✓")) return "text-success";
  if (line.startsWith("$")) return "text-console-bright";
  return "text-console-muted";
}

/** Terminal log (A-03, A-09, A-10). */
export function ScrTerminal({ agent, state }: ScreenProps) {
  const log = agent.log ?? [];
  const visibleCount = Math.max(1, Math.min(log.length, Math.floor(state.local / (agent.dur / log.length)) + 1));
  const rootStyle: CssVars = agentColorVars(agent.key);
  return (
    <div className={`mc-console ${CONSOLE_CLASS} px-[1.1em] py-[1em] leading-[1.6]`} style={rootStyle}>
      {log.slice(0, visibleCount).map((line, index) => (
        <div key={index} className={`whitespace-pre ${logLineColor(line)}`}>
          {line.startsWith("$") ? (
            <>
              <span className="text-console-prompt">$</span>
              {line.slice(1)}
            </>
          ) : (
            line
          )}
        </div>
      ))}
      {state.status === "running" ? <span className="inline-block h-[1.1em] w-[.55em] animate-blink bg-(--c)" /> : null}
    </div>
  );
}

interface TraceRow {
  name: string;
  start: number;
  end: number;
}

const TRACE_ROWS: readonly TraceRow[] = [
  { name: "document", start: 0, end: 12 },
  { name: "app.js", start: 8, end: 30 },
  { name: "hero.jpg  2.1MB", start: 10, end: 78 },
  { name: "fonts.css", start: 9, end: 16 },
  { name: "/api/reviews", start: 30, end: 52 },
  { name: "analytics.js", start: 40, end: 50 },
];

/** Performance trace (A-06): a dark DevTools-style panel. */
export function ScrPerf({ state }: ScreenProps) {
  const growth = Math.min(1, state.local / 10);
  return (
    <div className={`mc-console ${CONSOLE_CLASS} flex flex-col gap-[.55em] px-[1.1em] py-[1em]`}>
      <div className="mb-[.3em] flex gap-[1.4em] text-[.95em]">
        <span className={state.idx >= 2 ? "text-danger" : "text-console-bright"}>LCP {state.idx >= 2 ? "4.8s" : "…"}</span>
        <span>CLS 0.02</span>
        <span>TBT 310ms</span>
      </div>
      {TRACE_ROWS.map((row, index) => {
        const barStyle: CssVars = { left: `${row.start}%`, width: `${(row.end - row.start) * growth}%` };
        const isHero = index === 2;
        return (
          <div
            key={row.name}
            className={`grid grid-cols-[9em_1fr] items-center text-[.85em] ${isHero && state.idx >= 3 ? "text-console-bright" : "text-console-muted"}`}
          >
            <span>{row.name}</span>
            <span className="relative h-[.8em]">
              <span
                className={`absolute h-full rounded-[2px] transition-[width] duration-500 ease-out-mc ${isHero ? "bg-agent-performance" : "bg-console-bar"}`}
                style={barStyle}
              />
            </span>
          </div>
        );
      })}
    </div>
  );
}

interface ApiRequest {
  method: string;
  path: string;
  status: number;
  bad?: boolean;
}

const API_REQUESTS: readonly ApiRequest[] = [
  { method: "POST", path: "/api/cart/items", status: 201 },
  { method: "GET", path: "/api/products?limit=20", status: 200 },
  { method: "PATCH", path: "/api/orders/10482 qty=-3", status: 200, bad: true },
  { method: "POST", path: "/api/checkout", status: 402 },
  { method: "GET", path: "/api/orders/x", status: 404 },
  { method: "POST", path: "/api/cart/items {}", status: 422 },
  { method: "DELETE", path: "/api/cart/items/9", status: 204 },
];

function statusColor({ status, bad }: ApiRequest): string {
  if (bad) return "text-danger";
  return status >= 400 ? "text-warning" : "text-success";
}

/** API request log (A-07). */
export function ScrApi({ state }: ScreenProps) {
  const visibleCount = Math.max(1, Math.min(API_REQUESTS.length, Math.floor(state.local / 3) + 1));
  return (
    <div className={`mc-console ${CONSOLE_CLASS} flex flex-col gap-[.3em] p-[1em] text-[.95em]`}>
      {API_REQUESTS.slice(0, visibleCount).map((request) => (
        <div
          key={`${request.method} ${request.path}`}
          className={`grid grid-cols-[4.5em_1fr_3em] rounded-[3px] px-[.4em] py-[.25em] ${request.bad ? "bg-console-bad-bg" : "bg-transparent"}`}
        >
          <span className="text-agent-api">{request.method}</span>
          <span className="truncate text-console-text">{request.path}</span>
          <span className={`text-right ${statusColor(request)}`}>{request.status}</span>
        </div>
      ))}
    </div>
  );
}
