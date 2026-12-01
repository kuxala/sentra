import type { BrowserContext, BrowserContextOptions } from "playwright";
import type { BrowserProfile } from "@sentra/contracts";
import { compatContextOptions, compatLaunchFor } from "./compat/session";
import type { CompatLaunch } from "./compat/session";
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

/** A compat profile needs stock Google Chrome (`browserChannel: chrome`) and it could not be launched. */
export class ChannelUnavailableError extends Error {
  constructor(reason: string) {
    super(`profile requires stock Google Chrome (channel chrome) and it could not be launched: ${reason}`);
    this.name = "ChannelUnavailableError";
  }
}

/** One owned execution context. P3 journals these through `PoolHooks`. */
export interface OwnedContextInfo {
  contextId: string;
  engine: BrowserProfile["engine"];
  attemptId: string;
  openedAt: string;
}

export interface EngineStartedInfo { engine: BrowserProfile["engine"]; version: string; launchMode: string; launchKey: string }
export interface EngineStoppedInfo { engine: BrowserProfile["engine"]; launchKey: string }
/** Resource ownership hooks. `launchKey` names the browser (default or compat launch), so several browsers are tracked apart. */
export interface PoolHooks {
  onEngineStarted?(info: EngineStartedInfo): void;
  onContextOpened?(info: OwnedContextInfo): void;
  onContextClosed?(info: OwnedContextInfo & { closedAt: string }): void;
  onEngineStopped?(info: EngineStoppedInfo): void;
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
  storageStatePath?: string;
  outsideSlots?: boolean;
}

export interface PoolContext {
  context: BrowserContext;
  engineVersion: string;
  launchMode: LocalBrowser["launchMode"];
  browserName: string;
  /** Closes the context and releases its slot. Idempotent. */
  close(): Promise<void>;
}

/**
 * Context options derived from the profile: screen, touch, scale and blocked service workers, plus the compat
 * identity's locale and timezone when the profile has an identity axis.
 */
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
    ...compatContextOptions(profile),
  };
}

/** Pool key of the default launch (`SENTRA_BROWSER_CHANNEL`, hidden scrollbars). */
const DEFAULT_LAUNCH_KEY = "default";

/**
 * Local engine pool: lazily started headless browsers (the default one, plus one per distinct compat launch:
 * stock Chrome, classic or hidden scrollbars), a fresh isolated context per execution/attempt, bounded
 * admission (one slot by default; P3 raises it from measured capacity), owned-resource hooks.
 */
export class BrowserPool {
  private readonly browsers = new Map<string, LocalBrowser>();
  private readonly starting = new Map<string, Promise<LocalBrowser>>();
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

  async openContext({ profile, attemptId, storageStatePath, outsideSlots = false }: OpenContextParams): Promise<PoolContext> {
    if (profile.engine !== "chromium") {
      throw new EngineUnavailableError(profile.engine);
    }
    if (!outsideSlots && this.openContexts >= this.slotLimit) {
      throw new NoBrowserSlotError(this.slotLimit);
    }
    const slotted = outsideSlots ? 0 : 1;
    this.openContexts += slotted;
    this.peakContexts = Math.max(this.peakContexts, this.openContexts);
    let local: LocalBrowser;
    let context: BrowserContext;
    try {
      local = await this.ensureBrowser(compatLaunchFor(profile));
      context = await local.browser.newContext({ ...contextOptionsFor(profile), ...(storageStatePath === undefined ? {} : { storageState: storageStatePath }) });
    } catch (error) {
      this.openContexts -= slotted;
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
          this.openContexts -= slotted;
          this.hooks.onContextClosed?.({ ...info, closedAt: new Date().toISOString() });
        }
      },
    };
  }

  /** Best-effort eager launch of the default browser so cold startup overlaps with app init. */
  prewarmDefault(): Promise<void> {
    return this.ensureBrowser(null).then(
      () => undefined,
      () => undefined,
    );
  }

  /** The browser stays warm across runs; a run that needs the other headed mode restarts it. */
  async useHeaded(headed: boolean): Promise<void> {
    if (headed !== this.headed && (this.browsers.size > 0 || this.starting.size > 0)) {
      await this.shutdown();
    }
    this.headed = headed;
  }

  /** Closes every engine this pool launched. Open contexts must be closed first by their sessions. */
  async shutdown(): Promise<void> {
    const pending = await Promise.all([...this.starting.entries()].map(async ([launchKey, start]): Promise<[string, LocalBrowser | null]> => [launchKey, await start.catch(() => null)]));
    const locals = new Map<LocalBrowser, string>();
    for (const [launchKey, local] of [...this.browsers.entries(), ...pending]) if (local !== null) locals.set(local, launchKey);
    this.browsers.clear();
    this.starting.clear();
    await Promise.allSettled(
      [...locals.entries()].map(async ([local, launchKey]) => {
        await local.stop();
        this.hooks.onEngineStopped?.({ engine: local.engine, launchKey });
      }),
    );
  }

  /** `null` is the default launch; a compat launch gets its own browser (stock Chrome, scrollbar flag). */
  private async ensureBrowser(launch: CompatLaunch | null): Promise<LocalBrowser> {
    const key = launch?.key ?? DEFAULT_LAUNCH_KEY;
    const running = this.browsers.get(key);
    if (running !== undefined) {
      return running;
    }
    let starting = this.starting.get(key);
    if (starting === undefined) {
      const params = launch === null ? { headed: this.headed } : { headed: this.headed, channel: launch.channel, extraArgs: launch.args, ignoreDefaultArgs: launch.ignoreDefaultArgs };
      starting = startLocalChromium(params).then((local) => {
        this.browsers.set(key, local);
        local.browser.on("disconnected", () => {
          if (this.browsers.get(key) === local) {
            this.browsers.delete(key);
            this.starting.delete(key);
          }
        });
        this.browsersStarted += 1;
        this.hooks.onEngineStarted?.({
          engine: local.engine,
          version: local.browserVersion,
          launchMode: local.launchMode,
          launchKey: key,
        });
        return local;
      });
      this.starting.set(key, starting);
    }
    try {
      return await starting;
    } catch (error) {
      this.starting.delete(key);
      if (launch?.channel === "chrome") {
        throw new ChannelUnavailableError(error instanceof Error ? error.message.split("\n")[0] ?? error.message : String(error));
      }
      throw error;
    }
  }
}
