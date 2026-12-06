import { existsSync } from "node:fs";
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
  /** Overrides `SENTRA_BROWSER_CHANNEL`. Compat profiles force `chrome` (P6, index question 5). */
  channel?: BrowserChannel | undefined;
  /** Extra switches and Playwright defaults to drop, for a compat launch (P6 scrollbar axis). */
  extraArgs?: string[] | undefined;
  ignoreDefaultArgs?: string[] | undefined;
}

/** Playwright's pinned Chromium (default) or the user's installed Google Chrome. */
export type BrowserChannel = "chromium" | "chrome";

export type BrowserLaunchMode = NonNullable<LocalBrowser["launchMode"]>;

export interface ResolveLaunchModeParams {
  headed: boolean;
  channel?: BrowserChannel | undefined;
}

export interface ResolvedLaunch {
  channel: BrowserChannel;
  launchMode: BrowserLaunchMode;
}

const BROWSER_CHANNEL_ENV = "SENTRA_BROWSER_CHANNEL";

function readBrowserChannel(): BrowserChannel {
  const value = process.env[BROWSER_CHANNEL_ENV];
  if (value === undefined || value === "") {
    return "chromium";
  }
  if (value === "chromium" || value === "chrome") {
    return value;
  }
  throw new Error(`${BROWSER_CHANNEL_ENV} must be chromium or chrome, got ${value}`);
}

function resolveLaunch({ headed, channel: forced }: ResolveLaunchModeParams): ResolvedLaunch {
  const channel = forced ?? readBrowserChannel();
  if (channel === "chrome") {
    return { channel, launchMode: headed ? "chrome-headed" : "chrome-new-headless" };
  }
  return { channel, launchMode: headed ? "headed-chromium" : "headless-shell" };
}

/** Run from the Sentra repo; installs the Chromium and headless shell builds Playwright is pinned to. */
export const BROWSER_INSTALL_COMMAND = "npm run install:browsers -w @sentra/runner";

export interface FindMissingChromiumParams {
  headed: boolean;
  channel?: BrowserChannel | undefined;
  /** Test seam: Playwright's full Chromium path. Defaults to `chromium.executablePath()`. */
  chromiumExecutablePath?: string;
  /** Test seam: defaults to `fs.existsSync`. */
  pathExists?: (path: string) => boolean;
}

/**
 * Path of the Playwright browser a launch would need but the machine lacks, or null when present
 * (or not checkable: the `chrome` channel, or a custom browsers path). `chromium.executablePath()` is the
 * full Chromium; the headless shell has no public accessor in 1.65, so its sibling
 * `chromium_headless_shell-<revision>/INSTALLATION_COMPLETE` marker (written by `playwright install`) is checked.
 */
export function findMissingChromium({ headed, channel: forced, chromiumExecutablePath, pathExists = existsSync }: FindMissingChromiumParams): string | null {
  if ((forced ?? readBrowserChannel()) === "chrome") {
    return null;
  }
  const fullChromium = chromiumExecutablePath ?? chromium.executablePath();
  if (headed) {
    return fullChromium !== "" && !pathExists(fullChromium) ? fullChromium : null;
  }
  const match = /^(.*[\\/])chromium-(\d+)[\\/]/.exec(fullChromium);
  if (match === null) {
    return null;
  }
  const marker = `${match[1]}chromium_headless_shell-${match[2]}/INSTALLATION_COMPLETE`;
  return pathExists(marker) ? null : marker;
}

export function browserNotInstalledMessage({ missingPath }: { missingPath: string }): string {
  return `Playwright Chromium is not installed (missing ${missingPath}). Run from the Sentra repo: ${BROWSER_INSTALL_COMMAND}`;
}

/** Launch mode for the current `SENTRA_BROWSER_CHANNEL`. Reads the variable and launches nothing. */
export function resolveLaunchMode({ headed }: ResolveLaunchModeParams): BrowserLaunchMode {
  return resolveLaunch({ headed }).launchMode;
}

/**
 * Starts the local browser selected by `SENTRA_BROWSER_CHANNEL`. Unset or empty uses the pinned
 * local headless Chromium. `chromium.launch()` defaults to the headless shell in Playwright 1.65
 * (P0: 313 ms launch versus 2552 ms for full Chromium, same engine version). `chrome` launches the
 * installed Google Chrome through Playwright's `chrome` channel and never falls back. The Chromium
 * default requires `npm run install:browsers -w @sentra/runner` once on the machine.
 */
export async function startLocalChromium({ headed, channel: forced, extraArgs, ignoreDefaultArgs }: StartLocalChromiumParams = { headed: false }): Promise<LocalBrowser> {
  const { channel, launchMode } = resolveLaunch({ headed, channel: forced });
  const browser = await chromium
    .launch({
      headless: !headed,
      ...(channel === "chrome" ? { channel: "chrome" } : {}),
      ...(extraArgs === undefined || extraArgs.length === 0 ? {} : { args: extraArgs }),
      ...(ignoreDefaultArgs === undefined || ignoreDefaultArgs.length === 0 ? {} : { ignoreDefaultArgs }),
    })
    .catch((error: unknown) => {
      const missing = channel === "chromium" && error instanceof Error ? /Executable doesn't exist at ([^\r\n]+)/.exec(error.message) : null;
      throw missing === null ? error : new Error(browserNotInstalledMessage({ missingPath: missing[1] ?? "" }));
    });
  let stopped = false;
  return {
    engine: "chromium",
    browserName: channel === "chrome" ? "Google Chrome" : "Chromium",
    browserVersion: browser.version(),
    launchMode,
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
