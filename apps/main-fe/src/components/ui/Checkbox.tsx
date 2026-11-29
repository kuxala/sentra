import { useId } from "react";
import type { ReactNode } from "react";
import { Icon } from "./Icon";

export interface CheckboxProps {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
}

export function Checkbox({ checked = false, onChange, label, description, disabled = false, className = "" }: CheckboxProps) {
  const labelId = useId();
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-labelledby={label ? labelId : undefined}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
      className={`group flex cursor-pointer items-start gap-[9px] border-0 bg-transparent p-0 text-left font-sans outline-none disabled:cursor-default disabled:opacity-45 ${className}`}
    >
      <span
        className={`mt-px inline-flex size-[15px] flex-none items-center justify-center rounded-xs transition-colors duration-140 group-focus-visible:shadow-focus ${
          checked ? "bg-primary text-on-inverse" : "bg-sunken inset-ring-1 inset-ring-strong-line"
        }`}
      >
        {checked ? <Icon name="check" size={11} /> : null}
      </span>
      {label || description ? (
        <span className="flex flex-col gap-0.5">
          {label ? (
            <span id={labelId} className="text-base text-primary">
              {label}
            </span>
          ) : null}
          {description ? <span className="text-sm text-tertiary">{description}</span> : null}
        </span>
      ) : null}
    </button>
  );
}
