import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { chromium } from "playwright";

/**
 * Picks the browser a CLI run uses: the user's installed Google Chrome, then Playwright's downloaded
 * Chromium, then a one-time Chromium download. The choice is published through
 * `SENTRA_BROWSER_CHANNEL`, which the runner reads (`browser/local-browser.ts`).
 *
 * The download runs Playwright's own CLI through `process.execPath`, never `npx`/`npm` or a shell
 * string, so it works on Windows where `npm` and `npx` are `.cmd` shims.
 */

const BROWSER_CHANNEL_ENV = "SENTRA_BROWSER_CHANNEL";
const LAUNCH_TIMEOUT_MS = 30_000;
const DOWNLOAD_MESSAGE = "Downloading Chromium once for Sentra (about 150 MB)…";
const LINUX_DEPS_HINT = "run: npx playwright install-deps chromium";

/** The only Playwright failure this module can fix: the browser binary was never downloaded. */
const MISSING_EXECUTABLE = /Executable doesn't exist/i;

export type BrowserChoice =
  | { kind: "chrome"; version: string }
  | { kind: "chromium"; version: string }
  | { kind: "failed"; reason: string; hint: string };

export interface EnsureBrowserParams {
  log: (message: string) => void;
}

interface TryLaunchParams {
  channel: "chrome" | "chromium";
}

interface InstallChromiumParams {
  cliPath: string;
}

interface FailedChoiceParams {
  reason: string;
}

type LaunchAttempt = { kind: "launched"; version: string } | { kind: "failed"; reason: string };

type InstallResult = { ok: true } | { ok: false; reason: string };

async function tryLaunch({ channel }: TryLaunchParams): Promise<LaunchAttempt> {
  try {
    const browser = await chromium.launch({
      headless: true,
      timeout: LAUNCH_TIMEOUT_MS,
      ...(channel === "chrome" ? { channel } : {}),
    });
    const version = browser.version();
    await browser.close();
    return { kind: "launched", version };
  } catch (error) {
    return { kind: "failed", reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Playwright 1.65 does not export `playwright/cli.js`, so the CLI is found next to the package entry
 * that is exported (`playwright/package.json`). Null when the package cannot be resolved.
 */
function resolvePlaywrightCliPath(): string | null {
  try {
    const require = createRequire(import.meta.url);
    return join(dirname(require.resolve("playwright/package.json")), "cli.js");
  } catch {
    return null;
  }
}

/** `node <playwright cli.js> install chromium`, with Playwright's progress on our own stdout/stderr. */
function installChromium({ cliPath }: InstallChromiumParams): Promise<InstallResult> {
  return new Promise<InstallResult>((resolve) => {
    const child = spawn(process.execPath, [cliPath, "install", "chromium"], {
      stdio: "inherit",
      shell: false,
      windowsHide: true,
    });
    child.once("error", (error) => resolve({ ok: false, reason: error.message }));
    child.once("exit", (code, signal) =>
      resolve(
        code === 0
          ? { ok: true }
          : { ok: false, reason: `playwright install chromium exited with ${signal ?? `code ${code ?? "unknown"}`}` },
      ),
    );
  });
}

function failed({ reason }: FailedChoiceParams): BrowserChoice {
  return { kind: "failed", reason, hint: process.platform === "linux" ? LINUX_DEPS_HINT : reason };
}

/**
 * Chooses and publishes `SENTRA_BROWSER_CHANNEL`. Returns the choice; a `failed` result carries the
 * reason and a hint the CLI prints before it exits.
 */
export async function ensureBrowser({ log }: EnsureBrowserParams): Promise<BrowserChoice> {
  const chrome = await tryLaunch({ channel: "chrome" });
  if (chrome.kind === "launched") {
    process.env[BROWSER_CHANNEL_ENV] = "chrome";
    return { kind: "chrome", version: chrome.version };
  }

  const chromiumAttempt = await tryLaunch({ channel: "chromium" });
  if (chromiumAttempt.kind === "launched") {
    process.env[BROWSER_CHANNEL_ENV] = "chromium";
    return { kind: "chromium", version: chromiumAttempt.version };
  }
  if (!MISSING_EXECUTABLE.test(chromiumAttempt.reason)) {
    return failed({ reason: chromiumAttempt.reason });
  }

  log(DOWNLOAD_MESSAGE);
  const cliPath = resolvePlaywrightCliPath();
  if (cliPath === null) {
    return failed({ reason: "could not find Playwright's cli.js in the installed playwright package" });
  }
  const installed = await installChromium({ cliPath });
  if (!installed.ok) {
    return failed({ reason: installed.reason });
  }

  const retried = await tryLaunch({ channel: "chromium" });
  if (retried.kind === "launched") {
    process.env[BROWSER_CHANNEL_ENV] = "chromium";
    return { kind: "chromium", version: retried.version };
  }
  return failed({ reason: retried.reason });
}
