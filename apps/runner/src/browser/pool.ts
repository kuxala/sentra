import type { BrowserContext, BrowserContextOptions } from "playwright";
import type { BrowserProfile } from "@sentra/contracts";
import { startLocalChromium } from "./local-browser";
import type { LocalBrowser } from "./local-browser";

export class NoBrowserSlotError extends Error {
  constructor(limit: number) {
    super(`no free browser slot (limit ${limit}); admission is one slot until capacity is measured`);
    this.name = "NoBrowserSlotError";
  }
}

export class EngineUnavailableError extends Error {
  constructor(engine: string) {
    super(`engine ${engine} is not available in this runner (Chromium only until P13)`);
    this.name = "EngineUnavailableError";
  }
}

/** One owned execution context. P3 journals these through `PoolHooks`. */
export interface OwnedContextInfo {
  contextId: string;
  engine: BrowserProfile["engine"];
  attemptId: string;
  openedAt: string;
}

/** Resource ownership hooks. P3 writes the journal here; P2 only calls them. */
export interface PoolHooks {
  onEngineStarted?(info: { engine: BrowserProfile["engine"]; version: string; launchMode: string }): void;
  onContextOpened?(info: OwnedContextInfo): void;
  onContextClosed?(info: OwnedContextInfo & { closedAt: string }): void;
  onEngineStopped?(info: { engine: BrowserProfile["engine"] }): void;
}

/** Peaks are distinct numbers: engine processes (browsers launched), contexts and pages are never conflated. */
export interface PoolStats {
  slotLimit: number;
  engineBrowsersStarted: number;
  openContexts: number;
  openPages: number;
  peakContexts: number;
  peakPages: number;
}

export interface OpenContextParams {
  profile: BrowserProfile;
  attemptId: string;
}

export interface PoolContext {
  context: BrowserContext;
  engineVersion: string;
  launchMode: LocalBrowser["launchMode"];
  browserName: string;
  /** Closes the context and releases its slot. Idempotent. */
  close(): Promise<void>;
}

/** Context options derived from the profile: screen, touch, scale and blocked service workers. */
export function contextOptionsFor(profile: BrowserProfile): BrowserContextOptions {
  const { viewport, deviceScaleFactor, touch } = profile.screen;
  return {
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor,
    hasTouch: touch,
    isMobile: touch,
    serviceWorkers: "block",
    acceptDownloads: false,
    permissions: [],
  };
}

/**
 * Local engine pool: one lazily started headless browser, a fresh isolated context per execution/attempt,
 * bounded admission (one slot by default; P3 raises it from measured capacity), owned-resource hooks.
 */
export class BrowserPool {
  private localBrowser: LocalBrowser | null = null;
  private starting: Promise<LocalBrowser> | null = null;
  private slotLimit = 1;
  private headed = false;
  private openContexts = 0;
  private openPages = 0;
  private peakContexts = 0;
  private peakPages = 0;
  private browsersStarted = 0;
  private contextSequence = 0;

  constructor(private readonly hooks: PoolHooks = {}) {}

  /** P3 owns the effective limit. Lowering it never closes contexts already admitted. */
  setSlotLimit(limit: number): void {
    this.slotLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  }

  /** Applies to the next browser launch only; a running browser keeps its mode. The run manager resets it per run. */
  setHeaded(headed: boolean): void {
    this.headed = headed;
  }

  stats(): PoolStats {
    return {
      slotLimit: this.slotLimit,
      engineBrowsersStarted: this.browsersStarted,
      openContexts: this.openContexts,
      openPages: this.openPages,
      peakContexts: this.peakContexts,
      peakPages: this.peakPages,
    };
  }

  /** Restarts peak counting from what is open now (per-tier capacity measurement). */
  resetPeaks(): void {
    this.peakContexts = this.openContexts;
    this.peakPages = this.openPages;
  }

  /** Called by the session when its single page opens or closes. */
  pageOpened(): void {
    this.openPages += 1;
    this.peakPages = Math.max(this.peakPages, this.openPages);
  }

  pageClosed(): void {
    this.openPages = Math.max(0, this.openPages - 1);
  }

  async openContext({ profile, attemptId }: OpenContextParams): Promise<PoolContext> {
    if (profile.engine !== "chromium") {
      throw new EngineUnavailableError(profile.engine);
    }
    if (this.openContexts >= this.slotLimit) {
      throw new NoBrowserSlotError(this.slotLimit);
    }
    this.openContexts += 1;
    this.peakContexts = Math.max(this.peakContexts, this.openContexts);
    let local: LocalBrowser;
    let context: BrowserContext;
    try {
      local = await this.ensureBrowser();
      context = await local.browser.newContext(contextOptionsFor(profile));
    } catch (error) {
      this.openContexts -= 1;
      throw error;
    }
    this.contextSequence += 1;
    const info: OwnedContextInfo = {
      contextId: `ctx-${this.contextSequence}`,
      engine: profile.engine,
      attemptId,
      openedAt: new Date().toISOString(),
    };
    this.hooks.onContextOpened?.(info);
    let closed = false;
    return {
      context,
      engineVersion: local.browserVersion,
      launchMode: local.launchMode,
      browserName: local.browserName,
      close: async (): Promise<void> => {
        if (closed) {
          return;
        }
        closed = true;
        try {
          await context.close();
        } finally {
          this.openContexts -= 1;
          this.hooks.onContextClosed?.({ ...info, closedAt: new Date().toISOString() });
        }
      },
    };
  }

  /** Closes the engine this pool launched. Open contexts must be closed first by their sessions. */
  async shutdown(): Promise<void> {
    const local = this.localBrowser ?? (await this.starting?.catch(() => null)) ?? null;
    this.localBrowser = null;
    this.starting = null;
    if (local !== null) {
      await local.stop();
      this.hooks.onEngineStopped?.({ engine: local.engine });
    }
  }

  private async ensureBrowser(): Promise<LocalBrowser> {
    if (this.localBrowser !== null) {
      return this.localBrowser;
    }
    this.starting ??= startLocalChromium({ headed: this.headed }).then((local) => {
      this.localBrowser = local;
      local.browser.on("disconnected", () => {
        if (this.localBrowser === local) {
          this.localBrowser = null;
          this.starting = null;
        }
      });
      this.browsersStarted += 1;
      this.hooks.onEngineStarted?.({
        engine: local.engine,
        version: local.browserVersion,
        launchMode: local.launchMode,
      });
      return local;
    });
    try {
      return await this.starting;
    } catch (error) {
      this.starting = null;
      throw error;
    }
  }
}
