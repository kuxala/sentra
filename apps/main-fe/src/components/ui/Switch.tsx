import type { ReactNode } from "react";

export interface SwitchProps {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
  className?: string;
}

export function Switch({ checked = false, onChange, label, disabled = false, className = "" }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
      className={`group inline-flex cursor-pointer items-center gap-[9px] border-0 bg-transparent p-0 text-left font-sans outline-none disabled:cursor-default disabled:opacity-45 ${className}`}
    >
      <span
        className={`relative h-4 w-7 flex-none rounded-full transition-colors duration-220 ease-out-mc group-focus-visible:shadow-focus ${
          checked ? "bg-signal" : "bg-default"
        }`}
      >
        <span
          className={`absolute top-0.5 size-3 rounded-full transition-[left] duration-220 ease-spring ${
            checked ? "left-3.5 bg-on-inverse" : "left-0.5 bg-switch-thumb-off"
          }`}
        />
      </span>
      {label ? <span className="text-base text-primary">{label}</span> : null}
    </button>
  );
}
