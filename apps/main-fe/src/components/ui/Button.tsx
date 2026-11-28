import type { MouseEventHandler, ReactNode } from "react";
import { Icon } from "./Icon";
import type { IconName } from "./icons";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "signal" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  iconRight?: IconName;
  loading?: boolean;
  disabled?: boolean;
  kbd?: string;
  fullWidth?: boolean;
  children?: ReactNode;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  type?: "button" | "submit" | "reset";
  className?: string;
}

interface ButtonSizeClasses {
  box: string;
  iconSize: number;
  spinner: string;
}

const SIZES: Record<ButtonSize, ButtonSizeClasses> = {
  sm: { box: "h-6 gap-[5px] px-2 text-sm", iconSize: 13, spinner: "size-[11px]" },
  md: { box: "h-[30px] gap-1.5 px-[11px] text-base", iconSize: 14, spinner: "size-3" },
  lg: { box: "h-9 gap-[7px] px-3.5 text-base", iconSize: 15, spinner: "size-[13px]" },
};

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "border-transparent bg-primary text-on-inverse enabled:hover:bg-strong",
  secondary: "border-default bg-raised text-primary enabled:hover:bg-hover",
  ghost: "border-transparent bg-transparent text-secondary enabled:hover:bg-hover enabled:hover:text-primary",
  signal: "border-transparent bg-signal text-on-inverse enabled:hover:bg-signal-strong",
  danger: "border-danger-line bg-danger-soft text-danger enabled:hover:bg-danger-mid",
};

export function Button({
  variant = "secondary",
  size = "md",
  icon,
  iconRight,
  loading = false,
  disabled = false,
  kbd,
  fullWidth = false,
  children,
  onClick,
  type = "button",
  className = "",
}: ButtonProps) {
  const sizeClasses = SIZES[size];
  return (
    <button
      type={type}
      disabled={disabled || loading}
      onClick={onClick}
      className={`inline-flex items-center justify-center whitespace-nowrap rounded-sm border font-sans font-medium leading-none outline-none transition-[background-color,color,transform] duration-140 ease-out-mc focus-visible:shadow-focus enabled:cursor-pointer enabled:active:scale-[.98] disabled:cursor-default ${
        disabled ? "opacity-40" : ""
      } ${fullWidth ? "w-full" : ""} ${sizeClasses.box} ${VARIANTS[variant]} ${className}`}
    >
      {loading ? (
        <span className={`animate-spin-mc rounded-full border-[1.5px] border-current border-r-transparent ${sizeClasses.spinner}`} />
      ) : icon ? (
        <Icon name={icon} size={sizeClasses.iconSize} />
      ) : null}
      {children}
      {iconRight ? <Icon name={iconRight} size={sizeClasses.iconSize} /> : null}
      {kbd ? <span className="rounded-xs bg-tertiary/20 px-1 py-0.5 font-mono text-2xs font-medium leading-none opacity-80">{kbd}</span> : null}
    </button>
  );
}
