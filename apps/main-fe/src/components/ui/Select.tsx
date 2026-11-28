import type { ChangeEventHandler, ReactNode } from "react";
import { Icon } from "./Icon";
import type { IconName } from "./icons";

export type SelectSize = "sm" | "md" | "lg";

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  label?: ReactNode;
  icon?: IconName;
  options?: Array<string | SelectOption>;
  value?: string;
  onChange?: ChangeEventHandler<HTMLSelectElement>;
  size?: SelectSize;
  disabled?: boolean;
  className?: string;
}

const HEIGHTS: Record<SelectSize, string> = {
  sm: "h-[26px]",
  md: "h-[30px]",
  lg: "h-9",
};

export function Select({ label, icon, options = [], value, onChange, size = "md", disabled = false, className = "" }: SelectProps) {
  return (
    <label className={`flex flex-col gap-1.5 ${className}`}>
      {label ? <span className="font-sans text-sm font-medium leading-snug text-secondary">{label}</span> : null}
      <span
        className={`relative flex items-center rounded-sm bg-raised inset-ring-1 inset-ring-default has-focus-visible:shadow-focus ${HEIGHTS[size]} ${
          disabled ? "opacity-50" : ""
        }`}
      >
        {icon ? <Icon name={icon} size={14} className="pointer-events-none absolute left-[9px] text-tertiary" /> : null}
        <select
          value={value}
          onChange={onChange}
          disabled={disabled}
          className={`size-full cursor-pointer appearance-none border-0 bg-transparent pr-7 font-sans text-base leading-none text-primary outline-none [&>option]:bg-raised ${
            icon ? "pl-[30px]" : "pl-[9px]"
          }`}
        >
          {options.map((option) => {
            const optionValue = typeof option === "string" ? option : option.value;
            const optionLabel = typeof option === "string" ? option : option.label;
            return (
              <option key={optionValue} value={optionValue}>
                {optionLabel}
              </option>
            );
          })}
        </select>
        <Icon name="chevrons-up-down" size={13} className="pointer-events-none absolute right-[9px] text-tertiary" />
      </span>
    </label>
  );
}
