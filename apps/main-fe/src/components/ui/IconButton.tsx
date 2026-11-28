import type { MouseEventHandler } from "react";
import { Icon } from "./Icon";
import type { IconName } from "./icons";

export type IconButtonVariant = "ghost" | "secondary";
export type IconButtonSize = "sm" | "md" | "lg";

export interface IconButtonProps {
  icon: IconName;
  label: string;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  active?: boolean;
  disabled?: boolean;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  className?: string;
}

interface IconButtonSizeClasses {
  box: string;
  iconSize: number;
}

const SIZES: Record<IconButtonSize, IconButtonSizeClasses> = {
  sm: { box: "size-[22px]", iconSize: 13 },
  md: { box: "size-7", iconSize: 15 },
  lg: { box: "size-[34px]", iconSize: 16 },
};

const VARIANT_IDLE: Record<IconButtonVariant, string> = {
  ghost: "border-transparent bg-transparent",
  secondary: "border-default bg-raised",
};

export function IconButton({ icon, label, variant = "ghost", size = "md", active = false, disabled = false, onClick, className = "" }: IconButtonProps) {
  const sizeClasses = SIZES[size];
  const state = active
    ? "bg-active text-primary"
    : `${VARIANT_IDLE[variant]} text-secondary enabled:hover:bg-hover enabled:hover:text-primary`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex flex-none items-center justify-center rounded-sm border p-0 outline-none transition-[background-color,color] duration-140 ease-out-mc focus-visible:shadow-focus enabled:cursor-pointer disabled:cursor-default disabled:opacity-40 ${
        active && variant === "ghost" ? "border-transparent" : active ? "border-default" : ""
      } ${sizeClasses.box} ${state} ${className}`}
    >
      <Icon name={icon} size={sizeClasses.iconSize} />
    </button>
  );
}
