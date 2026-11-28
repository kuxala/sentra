import type { ReactNode } from "react";
import { AgentCursor } from "./AgentCursor";
import { agentColorVars } from "./cssVars";
import type { CssVars } from "./cssVars";
import { BAR_CLASS, FALLBACK_POSITION, FIELD_CLASS, LABEL_CLASS, PAGE_CLASS, PRODUCTS } from "./screenStyles";
import type { CursorPosition } from "./screenStyles";
import type { ScreenProps } from "./screenTypes";

interface StoreProps {
  children: ReactNode;
  nav?: string[];
  active?: string;
  cart?: string;
}

const DEFAULT_NAV = ["Shop", "Sale"];

function Store({ children, nav = DEFAULT_NAV, active, cart = "Cart (1)" }: StoreProps) {
  return (
    <>
      <div className={BAR_CLASS}>
        <span className="text-[1.1em] font-bold tracking-[-.03em]">acme</span>
        {nav.map((item) => (
          <span key={item} className={`text-[.9em] ${item === active ? "font-semibold text-app-ink" : "font-normal text-app-muted"}`}>
            {item}
          </span>
        ))}
        <span className="flex-1" />
        <span className="text-[.9em] whitespace-nowrap text-app-muted">{cart}</span>
      </div>
      {children}
    </>
  );
}

function position(positions: readonly CursorPosition[], index: number): CursorPosition {
  return positions[Math.max(0, index)] ?? FALLBACK_POSITION;
}

const FORM_POSITIONS: readonly CursorPosition[] = [
  { x: "50%", y: "1.2em" },
  { x: "22%", y: "8.1em" },
  { x: "22%", y: "12.3em" },
  { x: "5.2em", y: "15.3em" },
  { x: "5em", y: "4.3em" },
  { x: "calc(100% - 3em)", y: "1.3em" },
  { x: "78%", y: "6.6em" },
];

/** Desktop checkout (A-01). */
export function ScrForm({ agent, state }: ScreenProps) {
  const index = state.idx;
  const cursor = position(FORM_POSITIONS, index);
  const buttonColor = index >= 4 ? "bg-app-green" : index === 3 ? "bg-app-btn-hover" : "bg-app-btn";
  return (
    <div className={PAGE_CLASS}>
      <Store>
        <div className="grid grid-cols-[1.4fr_1fr] gap-[1.3em] p-[1.1em]">
          <div className="flex min-w-0 flex-col gap-[.7em]">
            <div className="text-[1.25em] leading-[1.2] font-semibold tracking-[-.01em]">{index >= 4 ? "Order confirmed" : "Checkout"}</div>
            <div>
              <div className={LABEL_CLASS}>Email</div>
              <div className={FIELD_CLASS}>{index >= 1 ? "qa+01@acme.dev" : ""}</div>
            </div>
            <div>
              <div className={LABEL_CLASS}>Card</div>
              <div className={FIELD_CLASS}>{index >= 2 ? "4242 4242 4242 4242" : ""}</div>
            </div>
            <div className={`flex h-[2.3em] w-[9em] items-center justify-center rounded-[.35em] text-[.95em] font-semibold text-app-white ${buttonColor}`}>
              {index >= 4 ? "✓ Paid" : "Place order"}
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-[.6em] self-start rounded-[.5em] border border-app-line bg-app-soft p-[1em] text-[.95em]">
            <div className="text-[.8em] font-medium text-app-muted">{index >= 5 ? "Order #10482" : "Summary"}</div>
            <div className="flex justify-between gap-[.5em]">
              <span>Linen shirt</span>
              <span className="font-mono">$48.00</span>
            </div>
            <div className="flex justify-between gap-[.5em] text-app-muted">
              <span>Shipping</span>
              <span className="font-mono">$0.00</span>
            </div>
            <div className="h-px bg-app-line" />
            <div className="flex justify-between gap-[.5em] font-semibold">
              <span>Total</span>
              <span className="font-mono">$48.00</span>
            </div>
          </div>
        </div>
      </Store>
      <AgentCursor x={cursor.x} y={cursor.y} agent={agent.key} label={agent.id} clicking={index === 3} />
    </div>
  );
}

/** Phone cart (A-08, Android). Positions are in em so they track the layout at any size. */
export function ScrChaos({ agent, state }: ScreenProps) {
  const index = state.idx;
  const broke = index >= 3;
  const applied = index >= 2;
  const totalY = applied ? (broke ? "17.1em" : "15.9em") : "13.7em";
  const positions: readonly CursorPosition[] = [
    { x: "50%", y: "4.3em" },
    { x: "3.2em", y: "10.3em" },
    { x: "calc(100% - 2.6em)", y: "10.3em" },
    { x: "calc(100% - 3em)", y: totalY },
    { x: "calc(100% - 3em)", y: totalY },
    { x: ".5em", y: "9em" },
  ];
  const cursor = position(positions, index);
  const noteClass = "font-mono text-[.8em] leading-[1.4]";
  return (
    <div className={PAGE_CLASS}>
      <Store nav={[]} cart="Cart (1)">
        <div className="flex flex-col gap-[.8em] p-[1em]">
          <div className="text-[1.3em] leading-[1.2] font-semibold">Your cart</div>
          <div className="flex h-[2.6em] items-center gap-[.7em]">
            <span className="size-[2.6em] flex-none rounded-[.35em] bg-tint-1" />
            <span className="min-w-0 flex-1 truncate text-[.9em]">Canvas tote</span>
            <span className="font-mono text-[.85em]">$12.00</span>
          </div>
          <div className="flex gap-[.5em]">
            <div className={`${FIELD_CLASS} min-w-0 flex-1`}>{index >= 1 ? "SAVE12" : ""}</div>
            <div
              className={`flex h-[2.3em] w-[4.4em] flex-none items-center justify-center overflow-hidden rounded-[.35em] px-[.7em] font-sans font-semibold whitespace-nowrap text-app-white ${
                index === 2 ? "bg-app-btn-hover" : "bg-app-btn"
              }`}
            >
              Apply
            </div>
          </div>
          {applied ? (
            <div className="flex flex-col">
              <span className={`${noteClass} text-app-muted`}>SAVE12 applied −$12.00</span>
              {broke ? <span className={`${noteClass} text-app-red`}>SAVE12 applied −$12.00</span> : null}
            </div>
          ) : null}
          <div
            className={`flex justify-between rounded-[.4em] px-[.8em] py-[.6em] font-semibold ${
              broke ? "bg-app-red-bg outline-2 outline-app-red" : "bg-app-soft outline-1 outline-app-line"
            }`}
          >
            <span>Total</span>
            <span className={`font-mono ${broke ? "text-app-red" : ""}`}>{broke ? "−$12.00" : applied ? "$0.00" : "$12.00"}</span>
          </div>
        </div>
      </Store>
      <AgentCursor touch flip={index >= 2 && index <= 4} x={cursor.x} y={cursor.y} agent={agent.key} label={agent.id} clicking={index === 2} />
    </div>
  );
}

const CATALOG_INDEXES = [0, 1, 2, 3, 4, 5] as const;
const CATALOG_NAV = ["Shop", "Sale", "New"];

/** Catalog (A-02). */
export function ScrList({ agent, state }: ScreenProps) {
  const index = Math.max(0, state.idx);
  const hot = (index * 2 + 1) % 6;
  const col = hot % 3;
  const row = hot < 3 ? 0 : 1;
  const rootStyle: CssVars = agentColorVars(agent.key);
  return (
    <div className={PAGE_CLASS} style={rootStyle}>
      <Store active={index >= 1 ? "Sale" : "Shop"} nav={CATALOG_NAV}>
        <div className="grid grid-cols-[repeat(3,1fr)] gap-[.9em] p-[1.1em]">
          {CATALOG_INDEXES.map((k) => {
            const product = PRODUCTS[k];
            if (!product) return null;
            const priceColor = index >= 1 && k % 2 === 0 ? "text-app-red" : "text-app-muted";
            return (
              <div key={k} className="flex min-w-0 flex-col gap-[.35em]">
                <div className={`h-[3.4em] rounded-[.35em] ${product.tintClass} ${k === hot ? "outline-2 outline-offset-1 outline-(--c)" : ""}`} />
                <div className="flex justify-between gap-[.3em] text-[.8em] leading-[1.2]">
                  <span className="truncate">{product.name}</span>
                  <span className={`font-mono ${priceColor}`}>{product.price}</span>
                </div>
              </div>
            );
          })}
        </div>
      </Store>
      <AgentCursor
        x={`calc(1.1em + ${col} * (100% - 4em) / 3 + ${col} * .9em + (100% - 4em) / 6)`}
        y={`${2.4 + 1.1 + row * 5.25 + 1.9}em`}
        agent={agent.key}
        label={agent.id}
      />
    </div>
  );
}

const MOBILE_ORDER = [0, 1, 2, 3, 4, 5, 2, 1] as const;

const MOBILE_POSITIONS: readonly CursorPosition[] = [
  { x: "50%", y: "50%" },
  { x: "1.6em", y: "1.2em" },
  { x: "50%", y: "62%" },
  { x: "28%", y: "42%" },
  { x: "72%", y: "70%" },
  { x: "calc(100% - 1.8em)", y: "1.2em" },
];

/** Phone catalog (A-04, iOS). */
export function ScrMobile({ agent, state }: ScreenProps) {
  const index = state.idx;
  const scrollPercent = (state.local * 6) % 60;
  const cursor = position(MOBILE_POSITIONS, index);
  const rootStyle: CssVars = agentColorVars(agent.key);
  const gridStyle: CssVars = { transform: `translateY(-${scrollPercent}%)` };
  return (
    <div className={PAGE_CLASS} style={rootStyle}>
      <div className={`${BAR_CLASS} relative z-2 bg-app-white`}>
        <span className="text-[1.1em] leading-none">≡</span>
        <span className="flex-1 text-center text-[1.1em] font-bold tracking-[-.03em]">acme</span>
        <span className="text-[.9em] text-app-muted">Bag</span>
      </div>
      <div className="grid grid-cols-[1fr_1fr] gap-[.7em] p-[.8em] transition-transform duration-600 ease-out-mc" style={gridStyle}>
        {MOBILE_ORDER.map((k, n) => {
          const product = PRODUCTS[k];
          if (!product) return null;
          return (
            <div key={n} className="flex flex-col gap-[.3em]">
              <div className={`aspect-square rounded-[.4em] ${product.tintClass} ${n === 2 && index >= 3 ? "outline-2 outline-(--c)" : ""}`} />
              <div className="text-[.8em] leading-[1.2]">{product.name}</div>
              <div className="font-mono text-[.75em] text-app-muted">{product.price}</div>
            </div>
          );
        })}
      </div>
      {index >= 5 ? (
        <div className="absolute inset-x-0 bottom-0 z-3 flex animate-fade-up flex-col gap-[.6em] rounded-t-[.9em] bg-app-white p-[1em] shadow-sheet">
          <span className="h-[.25em] w-[2.6em] self-center rounded-[9px] bg-app-field-line" />
          <div className="font-semibold">Bag · 1 item</div>
          <div className="flex justify-between text-[.9em]">
            <span>Wool cap</span>
            <span className="font-mono">$24.00</span>
          </div>
          <div className="flex h-[2.3em] items-center justify-center rounded-[.4em] bg-app-btn text-[.9em] font-semibold text-app-white">Checkout</div>
        </div>
      ) : null}
      {index >= 1 ? (
        <AgentCursor
          touch
          flip={index === 4 || index === 5}
          x={cursor.x}
          y={cursor.y}
          agent={agent.key}
          label={agent.id}
          clicking={index === 3 || index === 4}
          className="z-6!"
        />
      ) : null}
    </div>
  );
}

interface VisualPaneProps {
  label: string;
  clip: boolean;
  flagged: boolean;
}

function VisualPane({ label, clip, flagged }: VisualPaneProps) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-[.5em]">
      <span className="flex gap-[.5em] font-mono text-[.8em] text-app-muted">
        {label}
        {clip && flagged ? <span className="font-semibold text-agent-visual">Δ 14px</span> : null}
      </span>
      <div className="relative flex flex-1 flex-col gap-[.5em] overflow-hidden rounded-[.4em] border border-app-field-line bg-app-white p-[.8em]">
        <div className="text-[.9em] font-semibold">Your cart</div>
        <div className="flex items-center gap-[.5em]">
          <span className="size-[2em] rounded-[.3em] bg-tint-1" />
          <span className="h-[.6em] w-[45%] rounded-[2px] bg-app-line" />
        </div>
        <div className="h-[.6em] w-[35%] rounded-[2px] bg-app-line" />
        <div
          className={`absolute bottom-[.8em] left-[.8em] flex h-[2.2em] items-center justify-center rounded-[.3em] bg-app-btn text-[.8em] font-semibold text-app-white ${
            clip ? "-right-[1.4em]" : "right-[.8em]"
          }`}
        >
          Checkout · $48.00
        </div>
        {clip && flagged ? <div className="absolute right-0 bottom-[.5em] h-[2.8em] w-[2.6em] border-2 border-agent-visual bg-visual-flag-bg" /> : null}
      </div>
    </div>
  );
}

/** Visual diff (A-05): baseline vs current of the same mobile cart. */
export function ScrVisual({ state }: ScreenProps) {
  const flagged = state.idx >= 3;
  return (
    <div className="mc-app absolute inset-0 flex gap-[1em] overflow-hidden bg-app-soft p-[1em] font-sans text-app-ink">
      <VisualPane label="baseline · main" clip={false} flagged={flagged} />
      <VisualPane label="current · a3f9c21" clip flagged={flagged} />
    </div>
  );
}
