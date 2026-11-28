import type { CSSProperties } from "react";
import { ICONS } from "./icons";
import type { IconName } from "./icons";

export interface IconProps {
  name: IconName;
  size?: number;
  /** Any CSS colour. Defaults to the surrounding text colour. */
  color?: string;
  className?: string;
  title?: string;
}

export function Icon({ name, size = 14, color = "currentColor", className = "", title }: IconProps) {
  const mask = `url("${ICONS[name]}") center / contain no-repeat`;
  const maskStyle: CSSProperties = { width: size, height: size, background: color, WebkitMask: mask, mask };
  return (
    <span
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      className={`inline-block flex-none ${className}`}
      style={maskStyle}
    />
  );
}
