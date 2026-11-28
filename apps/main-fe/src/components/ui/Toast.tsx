import type { MouseEventHandler, ReactNode } from "react";
import { Icon } from "./Icon";
import type { IconName } from "./icons";

export type ToastTone = "info" | "success" | "warning" | "danger" | "live";

export interface ToastProps {
  tone?: ToastTone;
  title: ReactNode;
  description?: ReactNode;
  action?: string;
  onAction?: MouseEventHandler<HTMLButtonElement>;
  onClose?: MouseEventHandler<HTMLButtonElement>;
  className?: string;
}

interface ToastToneClasses {
  icon: IconName;
  text: string;
}

const TONES: Record<ToastTone, ToastToneClasses> = {
  info: { icon: "info", text: "text-info" },
  success: { icon: "circle-check", text: "text-success" },
  warning: { icon: "triangle-alert", text: "text-warning" },
  danger: { icon: "bug", text: "text-danger" },
  live: { icon: "radio", text: "text-signal" },
};

export function Toast({ tone = "info", title, description, action, onAction, onClose, className = "" }: ToastProps) {
  const toneClasses = TONES[tone];
  return (
    <div
      role="status"
      className={`flex w-[340px] animate-fade-up items-start gap-2.5 rounded-lg bg-overlay px-3 py-[11px] shadow-lg ${className}`}
    >
      <Icon name={toneClasses.icon} size={15} className={`mt-px ${toneClasses.text}`} />
      <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <div className="font-sans text-base font-medium leading-[1.35] text-primary">{title}</div>
        {description ? <div className="text-sm leading-[1.45] text-secondary">{description}</div> : null}
        {action ? (
          <button
            type="button"
            onClick={onAction}
            className={`mt-1 cursor-pointer self-start rounded-xs border-0 bg-transparent p-0 font-sans text-sm font-medium leading-none outline-none focus-visible:shadow-focus ${toneClasses.text}`}
          >
            {action} →
          </button>
        ) : null}
      </div>
      {onClose ? (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onClose}
          className="inline-flex cursor-pointer rounded-xs border-0 bg-transparent p-0.5 text-tertiary outline-none focus-visible:shadow-focus"
        >
          <Icon name="x" size={13} />
        </button>
      ) : null}
    </div>
  );
}
