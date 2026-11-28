import type { ChangeEventHandler, HTMLInputTypeAttribute, ReactNode } from "react";
import { Icon } from "./Icon";
import type { IconName } from "./icons";

export type InputSize = "sm" | "md" | "lg";

export interface InputProps {
  label?: ReactNode;
  icon?: IconName;
  suffix?: ReactNode;
  mono?: boolean;
  size?: InputSize;
  value?: string;
  defaultValue?: string;
  onChange?: ChangeEventHandler<HTMLInputElement>;
  placeholder?: string;
  hint?: ReactNode;
  error?: ReactNode;
  disabled?: boolean;
  type?: HTMLInputTypeAttribute;
  className?: string;
}

const HEIGHTS: Record<InputSize, string> = {
  sm: "h-[26px]",
  md: "h-[30px]",
  lg: "h-9",
};

export function Input({
  label,
  icon,
  suffix,
  mono = false,
  size = "md",
  value,
  defaultValue,
  onChange,
  placeholder,
  hint,
  error,
  disabled = false,
  type = "text",
  className = "",
}: InputProps) {
  const message = error || hint;
  return (
    <label className={`flex flex-col gap-1.5 ${className}`}>
      {label ? <span className="font-sans text-sm font-medium leading-snug text-secondary">{label}</span> : null}
      <span
        className={`flex items-center gap-[7px] rounded-sm bg-sunken px-[9px] inset-ring-1 transition-shadow duration-140 ease-out-mc focus-within:shadow-[0_0_0_3px_var(--signal-a12)] ${
          error ? "inset-ring-danger" : "inset-ring-default focus-within:inset-ring-signal"
        } ${disabled ? "opacity-50" : ""} ${HEIGHTS[size]}`}
      >
        {icon ? <Icon name={icon} size={14} className="text-tertiary" /> : null}
        <input
          type={type}
          value={value}
          defaultValue={defaultValue}
          onChange={onChange}
          placeholder={placeholder}
          disabled={disabled}
          className={`min-w-0 flex-1 border-0 bg-transparent leading-none text-primary outline-none ${mono ? "font-mono text-sm" : "font-sans text-base"}`}
        />
        {suffix ? <span className="font-mono text-xs leading-none text-tertiary">{suffix}</span> : null}
      </span>
      {message ? <span className={`text-[11.5px] ${error ? "text-danger" : "text-tertiary"}`}>{message}</span> : null}
    </label>
  );
}
