import { chromium } from "playwright";
import type { Browser } from "playwright";
import type { Engine, RunnerLabel } from "@sentra/contracts";

export interface LocalBrowser {
  engine: Engine;
  browserName: string;
  browserVersion: string;
  launchMode: NonNullable<RunnerLabel["launchMode"]>;
  browser: Browser;
  /** Closes only the browser this module launched. Developer-owned browsers are never touched. */
  stop(): Promise<void>;
}

export interface StartLocalChromiumParams {
  /** Visible windows (full Chromium) instead of the headless shell. */
  headed: boolean;
}

/**
 * Starts the pinned local headless Chromium. `chromium.launch()` defaults to the headless shell in
 * Playwright 1.65 (P0: 313 ms launch versus 2552 ms for full Chromium, same engine version).
 * Requires `npm run install:browsers -w @sentra/runner` once on the machine.
 */
export async function startLocalChromium({ headed }: StartLocalChromiumParams = { headed: false }): Promise<LocalBrowser> {
  const browser = await chromium.launch({ headless: !headed });
  let stopped = false;
  return {
    engine: "chromium",
    browserName: "Chromium",
    browserVersion: browser.version(),
    launchMode: headed ? "headed-chromium" : "headless-shell",
    browser,
    async stop(): Promise<void> {
      if (stopped) {
        return;
      }
      stopped = true;
      await browser.close();
    },
  };
}
