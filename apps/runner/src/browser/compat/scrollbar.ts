import { createRequire } from "node:module";
import type { Page } from "playwright";
import type { ProfileScrollbar } from "@sentra/contracts";

/** Extra launch options for one scrollbar style. Empty arrays mean Playwright's defaults. */
export interface ScrollbarLaunchOptions {
  args: string[];
  ignoreDefaultArgs: string[];
}

/**
 * Playwright 1.65.1's own `--disable-features` switch (`chromiumSwitches.ts`). Chrome keeps only the last
 * `--disable-features` on the command line (P6 spike: a second one re-enabled `HttpsUpgrades`), so adding a
 * feature means replacing this exact switch with a merged one. Tied to the pinned Playwright version.
 */
const PLAYWRIGHT_VERSION = "1.65.1";
const PLAYWRIGHT_DISABLE_FEATURES =
  "--disable-features=AvoidUnnecessaryBeforeUnloadCheckSync,DestroyProfileOnBrowserClose,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,LensOverlay,MediaRouter,PaintHolding,ThirdPartyStoragePartitioning,AvoidCorsURLLoaderRestartOnRedirect,TcpPortRandomizationWin,OptimizationHints,NetworkTimeServiceQuerying,AimEnabled,PreconnectToSearch,msForceBrowserSignIn,msEdgeUpdateLaunchServicesPreferredVersion";

function installedPlaywrightVersion(): string {
  const require = createRequire(import.meta.url);
  const manifest: unknown = require("playwright/package.json");
  return manifest !== null && typeof manifest === "object" && "version" in manifest && typeof manifest.version === "string" ? manifest.version : "unknown";
}

export function showsScrollbars(scrollbar: ProfileScrollbar | undefined): boolean {
  return scrollbar === "classic";
}

/**
 * `classic`, measured on Chrome for Testing 158 on macOS: without Playwright's `--hide-scrollbars` headless
 * Chrome draws a 15 px gutter, as genuine Windows Chrome 158 does at DPR 1 (v2 references); disabling the
 * `OverlayScrollbar` feature also gives native `<select>` the Windows width (127 px, against 123 px with the
 * feature on). `overlay` (and no axis) keeps the launch default: hidden scrollbars, a 0 px gutter.
 * There is no per-context control, so the pool launches one browser per style.
 */
export function scrollbarLaunchOptions(scrollbar: ProfileScrollbar | undefined): ScrollbarLaunchOptions {
  if (scrollbar !== "classic") {
    return { args: [], ignoreDefaultArgs: [] };
  }
  const version = installedPlaywrightVersion();
  if (version !== PLAYWRIGHT_VERSION) {
    throw new Error(`classic scrollbars need Playwright ${PLAYWRIGHT_VERSION}'s --disable-features switch to merge into; installed ${version}`);
  }
  return {
    args: [`${PLAYWRIGHT_DISABLE_FEATURES},OverlayScrollbar`],
    ignoreDefaultArgs: ["--hide-scrollbars", PLAYWRIGHT_DISABLE_FEATURES],
  };
}

/** Reads the root gutter back on a page that overflows vertically: `innerWidth - clientWidth`. */
export async function measureScrollbarGutter(page: Page): Promise<number> {
  await page.setContent('<!doctype html><body style="margin:0"><div style="height:200vh"></div></body>');
  return page.evaluate(() => window.innerWidth - document.documentElement.clientWidth);
}
