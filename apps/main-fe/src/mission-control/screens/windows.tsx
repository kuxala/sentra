import type { CSSProperties, ReactNode } from "react";
import { Icon } from "../../components/ui/Icon";
import type { IconName } from "../../components/ui/icons";
import type { Platform } from "../types";

// Platform windows around a virtual computer: macOS, Windows, Linux terminal, iOS and Android phones.

const MAC_LIGHT_CLASSES = ["bg-mac-red", "bg-mac-yellow", "bg-mac-green"] as const;
const WINDOW_BUTTONS = ["minimize", "maximize", "close"] as const;

type GlyphKind = "minimize" | "maximize" | "close" | "back" | "forward" | "reload";

interface TrafficLightsProps {
  diameter: number;
}

function TrafficLights({ diameter }: TrafficLightsProps) {
  const style: CSSProperties = { gap: diameter * 0.7 };
  const dotStyle: CSSProperties = { width: diameter, height: diameter };
  return (
    <span className="inline-flex flex-none" style={style}>
      {MAC_LIGHT_CLASSES.map((colorClass) => (
        <span key={colorClass} className={`rounded-full shadow-traffic-light ${colorClass}`} style={dotStyle} />
      ))}
    </span>
  );
}

const GLYPH_PATHS: Record<GlyphKind, ReactNode> = {
  minimize: <path d="M1.5 5h7" />,
  maximize: <rect x="1.5" y="1.5" width="7" height="7" rx="1" />,
  close: <path d="M2 2l6 6M8 2l-6 6" />,
  back: <path d="M6.5 2 3.5 5l3 3" />,
  forward: <path d="M3.5 2l3 3-3 3" />,
  reload: <path d="M8.2 5a3.2 3.2 0 1 1-1-2.3M8.2 1.6v1.6H6.6" />,
};

interface GlyphProps {
  kind: GlyphKind;
  size?: number;
}

/** Window-control glyph. Takes its colour from the surrounding text colour. */
function Glyph({ kind, size = 10 }: GlyphProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="block flex-none"
    >
      {GLYPH_PATHS[kind]}
    </svg>
  );
}

interface FaviconProps {
  size: number;
}

function Favicon({ size }: FaviconProps) {
  const style: CSSProperties = { width: size, height: size, borderRadius: size * 0.22, fontSize: Math.round(size * 0.7), lineHeight: `${size}px` };
  return (
    <span className="flex-none bg-app-ink text-center font-sans font-bold text-app-white" style={style}>
      a
    </span>
  );
}

interface UrlPillProps {
  address: string;
  height: number;
  fontSize: number;
  wide?: boolean;
  className?: string;
}

function UrlPill({ address, height, fontSize, wide = false, className = "" }: UrlPillProps) {
  const style: CSSProperties = { height, fontSize };
  return (
    <span
      className={`inline-flex min-w-0 items-center gap-[5px] bg-win-pill px-[10px] font-sans leading-none text-win-fg-dim shadow-url-pill ${
        wide ? "justify-start rounded-full" : "justify-center rounded-[6px]"
      } ${className}`}
      style={style}
    >
      <Icon name="lock" size={fontSize - 1} className="opacity-75" />
      <span className="overflow-hidden text-ellipsis whitespace-nowrap text-win-fg">{address}</span>
    </span>
  );
}

function ScanLine() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-7 animate-[mc-scan_3.2s_linear_infinite] bg-[linear-gradient(180deg,transparent_0%,var(--scan)_50%,transparent_100%)]"
    />
  );
}

type ViewportTone = "page" | "terminal" | "bare";

const VIEWPORT_TONE_CLASS: Record<ViewportTone, string> = {
  page: "bg-app-white",
  terminal: "bg-console-bg",
  bare: "",
};

interface ViewportProps {
  tone: ViewportTone;
  running: boolean;
  children: ReactNode;
  className?: string;
}

/** The content area. It is a size container: screens scale with it through cqw units. */
function Viewport({ tone, running, children, className = "" }: ViewportProps) {
  return (
    <div className={`@container relative min-h-0 flex-1 overflow-hidden ${VIEWPORT_TONE_CLASS[tone]} ${className}`}>
      {children}
      {running ? <ScanLine /> : null}
    </div>
  );
}

export interface DesktopWindowProps {
  platform: Platform;
  id: string;
  address: string;
  big?: boolean;
  running?: boolean;
  children?: ReactNode;
}

export function DesktopWindow({ platform, id, address, big = false, running = false, children }: DesktopWindowProps) {
  const scale = big ? 1.3 : 1;
  const px = (base: number): number => Math.round(base * scale);
  const radius = platform.os === "windows" ? "rounded-[7px]" : "rounded-[9px]";
  const frameClass = `absolute inset-0 flex flex-col overflow-hidden ${radius}`;

  if (platform.window === "terminal") {
    const headerStyle: CSSProperties = { height: px(22) };
    const titleStyle: CSSProperties = { fontSize: px(10.5) };
    const buttonsStyle: CSSProperties = { gap: px(5) };
    const buttonStyle: CSSProperties = { width: px(14), height: px(14) };
    return (
      <div className={`${frameClass} bg-term-frame shadow-win-terminal`}>
        <div className="grid flex-none grid-cols-[1fr_auto_1fr] items-center border-b border-term-line px-[7px]" style={headerStyle}>
          <Icon name="terminal" size={px(11)} className="text-console-muted" />
          <span className="font-sans leading-none font-semibold whitespace-nowrap text-term-title" style={titleStyle}>
            agent@vm-{id.slice(2)}: ~
          </span>
          <span className="inline-flex justify-self-end text-term-title" style={buttonsStyle}>
            {WINDOW_BUTTONS.map((glyph) => (
              <span
                key={glyph}
                className={`flex items-center justify-center rounded-full ${glyph === "close" ? "bg-term-btn-close" : "bg-term-btn"}`}
                style={buttonStyle}
              >
                <Glyph kind={glyph} size={px(7)} />
              </span>
            ))}
          </span>
        </div>
        <Viewport tone="terminal" running={running}>
          {children}
        </Viewport>
      </div>
    );
  }

  if (platform.os === "windows") {
    const titleHeight = px(22);
    const fontSize = px(10.5);
    const titleBarStyle: CSSProperties = { height: titleHeight };
    const titleStyle: CSSProperties = { fontSize };
    const controlStyle: CSSProperties = { width: px(30), height: titleHeight };
    const toolbarStyle: CSSProperties = { height: px(24), gap: px(7) };
    return (
      <div className={`${frameClass} bg-win-bar shadow-win`}>
        <div className="flex flex-none items-center gap-[6px] pl-[9px]" style={titleBarStyle}>
          <Favicon size={px(11)} />
          <span className="min-w-0 flex-1 overflow-hidden font-sans text-ellipsis whitespace-nowrap text-win-fg" style={titleStyle}>
            {platform.title}
            <span className="text-win-fg-dim"> — {platform.app === "Edge" ? "Microsoft Edge" : "Google Chrome"}</span>
          </span>
          {WINDOW_BUTTONS.map((glyph) => (
            <span key={glyph} className="flex flex-none items-center justify-center text-win-fg" style={controlStyle}>
              <Glyph kind={glyph} size={px(9)} />
            </span>
          ))}
        </div>
        <div className="flex flex-none items-center px-[8px] pb-[3px] text-win-fg-dim" style={toolbarStyle}>
          <Glyph kind="back" size={px(10)} />
          <Glyph kind="forward" size={px(10)} />
          <Glyph kind="reload" size={px(10)} />
          <UrlPill wide address={address} height={px(17)} fontSize={fontSize} className="flex-1" />
        </div>
        <Viewport tone="page" running={running} className="border-t border-win-pill-line">
          {children}
        </Viewport>
      </div>
    );
  }

  // macOS
  const headerStyle: CSSProperties = { height: px(24) };
  return (
    <div className={`${frameClass} bg-win-bar shadow-win`}>
      <div className="grid flex-none grid-cols-[1fr_minmax(0,3fr)_1fr] items-center gap-[8px] border-b border-win-pill-line px-[9px]" style={headerStyle}>
        <TrafficLights diameter={px(8)} />
        <UrlPill address={address} height={px(16)} fontSize={px(10.5)} />
        <span className="inline-flex items-center gap-[4px] justify-self-end text-win-fg-dim">
          <Icon name={platform.app === "Safari" ? "brand-safari" : "brand-googlechrome"} size={px(10)} />
        </span>
      </div>
      <Viewport tone="page" running={running}>
        {children}
      </Viewport>
    </div>
  );
}

function StatusIcons() {
  const iconClass = "size-[4.2cqw]!";
  return (
    <span className="inline-flex items-center gap-[1.2cqw]">
      <Icon name="signal" size={10} className={iconClass} />
      <Icon name="wifi" size={10} className={iconClass} />
      <Icon name="battery-full" size={10} className="h-[4.2cqw]! w-[calc(4.2cqw_*_1.3)]!" />
    </span>
  );
}

export interface PhoneWindowProps {
  platform: Platform;
  address: string;
  running?: boolean;
  children?: ReactNode;
}

export function PhoneWindow({ platform, address, running = false, children }: PhoneWindowProps) {
  const ios = platform.os === "ios";
  const frameClass = ios
    ? "aspect-[9/19.5] rounded-[15%_/_6.9%] shadow-phone-ios"
    : "aspect-[9/20] rounded-[11%_/_5%] shadow-phone-android";
  return (
    <div className={`relative h-full flex-none [container-type:size] bg-phone-bezel ${frameClass}`}>
      <div
        className={`absolute inset-[3.4cqw] flex flex-col overflow-hidden bg-app-white text-phone-ink ${ios ? "rounded-[12.5cqw]" : "rounded-[8.5cqw]"}`}
      >
        <div
          className={`relative flex flex-none items-center justify-between font-sans text-[length:4.3cqw] leading-none font-semibold ${
            ios ? "h-[12.5cqw] pt-[1.5cqw] pr-[7cqw] pl-[9cqw]" : "h-[9cqw] px-[5.5cqw]"
          }`}
        >
          <span>9:41</span>
          {ios ? (
            <span className="absolute top-[2.6cqw] left-1/2 -ml-[15cqw] h-[8.6cqw] w-[30cqw] rounded-full bg-console-black" />
          ) : (
            <span className="absolute top-[2.2cqw] left-1/2 -ml-[2.2cqw] size-[4.4cqw] rounded-full bg-console-black shadow-phone-camera" />
          )}
          <StatusIcons />
        </div>
        {!ios ? (
          <div className="flex h-[11cqw] flex-none items-center gap-[2.4cqw] border-b border-app-line px-[3.5cqw]">
            <span className="flex h-[7.6cqw] min-w-0 flex-1 items-center gap-[1.6cqw] rounded-full bg-phone-pill px-[3cqw] font-sans text-[length:3.5cqw] leading-none text-chrome-ink">
              <Icon name="lock" size={8} className="size-[3cqw]!" />
              <span className="overflow-hidden text-ellipsis whitespace-nowrap">{address}</span>
            </span>
            <span className="flex size-[4.6cqw] items-center justify-center rounded-[1cqw] border-[1.5px] border-chrome-ink font-sans text-[length:2.8cqw] leading-none font-semibold">
              1
            </span>
            <Icon name="ellipsis-vertical" size={10} className="size-[4.4cqw]! text-chrome-ink" />
          </div>
        ) : null}
        <Viewport tone="bare" running={running}>
          {children}
        </Viewport>
        {ios ? (
          <div className="flex h-[13cqw] flex-none items-center border-t border-app-line bg-safari-bar px-[3.5cqw]">
            <span className="flex h-[8.4cqw] flex-1 items-center gap-[1.6cqw] rounded-[2.6cqw] bg-app-white px-[3cqw] font-sans text-[length:3.5cqw] leading-none text-phone-text shadow-address-bar">
              <span className="text-[length:3.2cqw] font-semibold">AA</span>
              <span className="flex-1" />
              <Icon name="lock" size={8} className="size-[3cqw]!" />
              <span className="overflow-hidden text-ellipsis whitespace-nowrap">{address.replace(/\/.*$/, "")}</span>
              <span className="flex-1" />
              <Icon name="rotate-cw" size={8} className="size-[3.2cqw]!" />
            </span>
          </div>
        ) : null}
        <div className={`flex flex-none items-center justify-center ${ios ? "h-[6cqw] bg-safari-bar" : "h-[5.5cqw] bg-app-white"}`}>
          <span className={`rounded-[9px] bg-phone-ink ${ios ? "h-[1.4cqw] w-[34cqw]" : "h-[1.1cqw] w-[26cqw]"}`} />
        </div>
      </div>
    </div>
  );
}

export interface PhoneMetaProps {
  platform: Platform;
  big?: boolean;
}

export function PhoneMeta({ platform, big = false }: PhoneMetaProps) {
  const scale = big ? 1.35 : 1;
  const px = (base: number): number => Math.round(base * scale);
  const brandIcon: IconName = `brand-${platform.icon}`;
  const columnStyle: CSSProperties = { gap: px(5) };
  const deviceStyle: CSSProperties = { fontSize: px(12.5) };
  const detailStyle: CSSProperties = { fontSize: px(10.5) };
  return (
    <div className="flex min-w-0 flex-col" style={columnStyle}>
      <Icon name={brandIcon} size={px(16)} className="text-primary" />
      <span className="font-sans leading-[1.2] font-semibold whitespace-nowrap text-primary" style={deviceStyle}>
        {platform.device}
      </span>
      <span className="font-mono leading-[1.3] whitespace-nowrap text-secondary" style={detailStyle}>
        {platform.version} · {platform.app}
      </span>
      <span className="font-mono leading-[1.3] whitespace-nowrap text-tertiary" style={detailStyle}>
        {platform.viewport}
      </span>
    </div>
  );
}
