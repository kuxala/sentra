import type { IconName } from "./icons";
import { Icon } from "./Icon";

export type SegmentedControlSize = "sm" | "md";

export interface SegmentedControlOption<TValue extends string = string> {
  value: TValue;
  label?: string;
  icon?: IconName;
  title?: string;
}

export interface SegmentedControlProps<TValue extends string = string> {
  options?: SegmentedControlOption<TValue>[];
  value?: TValue;
  onChange?: (value: TValue) => void;
  size?: SegmentedControlSize;
  className?: string;
}

export function SegmentedControl<TValue extends string = string>({ options = [], value, onChange, size = "md", className = "" }: SegmentedControlProps<TValue>) {
  const height = size === "sm" ? "h-[22px]" : "h-[26px]";
  return (
    <div role="tablist" className={`inline-flex gap-0.5 rounded-sm bg-sunken p-0.5 inset-ring-1 inset-ring-subtle ${className}`}>
      {options.map((option) => {
        const isOn = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={isOn}
            title={option.title}
            onClick={() => onChange?.(option.value)}
            className={`inline-flex cursor-pointer items-center gap-[5px] rounded-xs border-0 font-sans text-sm font-medium leading-none outline-none transition-[background-color,color] duration-140 focus-visible:shadow-focus ${height} ${
              option.label ? "px-[9px]" : "px-1.5"
            } ${isOn ? "bg-active text-primary inset-ring-1 inset-ring-default" : "bg-transparent text-tertiary"}`}
          >
            {option.icon ? <Icon name={option.icon} size={13} /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
