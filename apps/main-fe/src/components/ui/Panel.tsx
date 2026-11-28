import type { ReactNode } from "react";

export interface PanelProps {
  title?: string;
  count?: number | string;
  icon?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  padded?: boolean;
  children?: ReactNode;
  className?: string;
  bodyClassName?: string;
}

export function Panel({ title, count, icon, actions, footer, padded = true, children, className = "", bodyClassName = "" }: PanelProps) {
  return (
    <section className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg bg-panel shadow-highlight inset-ring-1 inset-ring-subtle ${className}`}>
      {title ? (
        <header className="flex h-9 flex-none items-center gap-2 border-b border-subtle pl-3 pr-2">
          {icon}
          <span className="font-sans text-sm font-semibold leading-none text-primary">{title}</span>
          {count !== undefined ? <span className="font-mono text-xs font-medium leading-none text-tertiary">{count}</span> : null}
          <span className="flex-1" />
          {actions}
        </header>
      ) : null}
      <div className={`min-h-0 flex-1 overflow-auto ${padded ? "p-3" : "p-0"} ${bodyClassName}`}>{children}</div>
      {footer ? <footer className="flex-none border-t border-subtle px-3 py-2">{footer}</footer> : null}
    </section>
  );
}
