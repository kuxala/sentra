import type { IconName } from "./icons";
import { Icon } from "./Icon";

export interface TabItem<TId extends string = string> {
  id: TId;
  label: string;
  icon?: IconName;
  count?: number | string;
  countTone?: "danger";
}

export interface TabsProps<TId extends string = string> {
  tabs?: TabItem<TId>[];
  value?: TId;
  onChange?: (id: TId) => void;
  className?: string;
}

export function Tabs<TId extends string = string>({ tabs = [], value, onChange, className = "" }: TabsProps<TId>) {
  return (
    <div role="tablist" className={`flex h-[34px] gap-4 border-b border-subtle ${className}`}>
      {tabs.map((tab) => {
        const isOn = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isOn}
            onClick={() => onChange?.(tab.id)}
            className={`relative inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 font-sans text-[12.5px] font-medium leading-none outline-none transition-colors duration-140 focus-visible:shadow-focus ${
              isOn ? "text-primary" : "text-tertiary"
            }`}
          >
            {tab.icon ? <Icon name={tab.icon} size={13} /> : null}
            {tab.label}
            {tab.count !== undefined ? (
              <span
                className={`rounded-xs px-[5px] py-0.5 font-mono text-[10.5px] font-medium leading-none ${isOn ? "bg-active" : "bg-raised"} ${
                  tab.countTone === "danger" ? "text-danger" : ""
                }`}
              >
                {tab.count}
              </span>
            ) : null}
            <span className={`absolute inset-x-0 -bottom-px h-0.5 rounded-[1px] transition-colors duration-140 ${isOn ? "bg-primary" : "bg-transparent"}`} />
          </button>
        );
      })}
    </div>
  );
}
