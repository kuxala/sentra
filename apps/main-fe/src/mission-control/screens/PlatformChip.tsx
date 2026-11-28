import { Icon } from "../../components/ui/Icon";
import type { IconName } from "../../components/ui/icons";
import type { Platform } from "../types";

export interface PlatformChipProps {
  platform: Platform;
  /** Adds the device or browser after the OS name. */
  full?: boolean;
}

export function PlatformChip({ platform, full = false }: PlatformChipProps) {
  const brandIcon: IconName = `brand-${platform.icon}`;
  const detail = platform.device || platform.app;
  return (
    <span
      title={`${platform.version} · ${detail}`}
      className="inline-flex h-[20px] flex-none items-center gap-[4px] rounded-xs bg-raised pr-[6px] pl-[5px] whitespace-nowrap text-secondary shadow-chip"
    >
      <Icon name={brandIcon} size={11} className="text-primary" />
      <span className="mc-plat-label font-sans text-[11px] leading-none font-medium">
        {platform.label}
        {full ? <span className="text-tertiary"> · {detail}</span> : null}
      </span>
    </span>
  );
}
