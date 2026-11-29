import { randomUUID } from "node:crypto";
import type { BrowserProfile } from "@sentra/contracts";
import type { StepExecutor } from "../browser/execute-step";
import type { SessionManager } from "../browser/session-manager";
import type { ActiveRunView } from "../run/run-manager";

export interface CrawlPage { url: string; depth: number }
export interface CrawlResult {
  pages: CrawlPage[];
  pagesVisited: number;
  truncated: boolean;
  gaps: string[];
}
export interface CrawlParams {
  run: ActiveRunView;
  sessions: SessionManager;
  executor: StepExecutor;
  profile: BrowserProfile;
}
interface QueueEntry extends CrawlPage { kind: "page" | "sitemap" }
interface DocumentLinks { links: string[]; sitemapUrls: string[]; sitemapIndexes: string[]; sitemap: boolean; clipped: boolean }
export interface CanonicalCrawlUrlParams { href: string; baseUrl: string; origin: string }
const DOWNLOAD = /\.(?:pdf|zip|gz|tar|7z|rar|exe|dmg|pkg|iso|csv|tsv|xlsx?|docx?|pptx?|png|jpe?g|gif|webp|svg|ico|mp[34]|webm|woff2?|ttf)(?:$|\/)/i;
const MAX_PAGES = 50;
const MAX_DEPTH = 3;
const MAX_LINKS_PER_DOCUMENT = 1000;
const MAX_QUEUE = 5000;
class MapEvidenceError extends Error {}

/** Used for crawling and coverage: fragments do not identify another loaded page. */
export function canonicalCrawlUrl({ href, baseUrl, origin }: CanonicalCrawlUrlParams): string | null {
  try {
    const url = new URL(href, baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.origin !== origin || url.username !== "" || url.password !== "") return null;
    url.hash = "";
    return url.href;
  } catch { return null; }
}

/** Navigation/evidence is exclusively through P4. DOM inspection here is passive, never an action. */
export async function crawlApp({ run, sessions, executor, profile }: CrawlParams): Promise<CrawlResult> {
  const origin = new URL(run.config.appUrl).origin;
  const startUrl = canonicalCrawlUrl({ href: run.config.appUrl, baseUrl: run.config.appUrl, origin });
  if (startUrl === null) throw new Error("Map requires a same-origin HTTP(S) app URL without credentials");
  const queue: QueueEntry[] = [{ url: startUrl, depth: 0, kind: "page" }, { url: new URL("/sitemap.xml", origin).href, depth: 0, kind: "sitemap" }];
  const scheduled = new Set(queue.map((entry) => entry.url));
  const pages = new Map<string, CrawlPage>();
  const gaps = new Set<string>([
    "Sitemap document loads count toward the 50-load crawl cap; mapping visits never count as initial-test coverage",
    "Off-origin/non-HTTP links, fragment-only duplicates, download attributes and known download extensions are excluded; sitemap edges consume crawl depth",
  ]);
  let pagesVisited = 0;
  let truncated = false;
  let cursor = 0;
  const enqueue = (entry: QueueEntry): void => {
    if (scheduled.has(entry.url)) return;
    if (DOWNLOAD.test(new URL(entry.url).pathname)) {
      gaps.add(`Skipped download candidate: ${entry.url}`);
      return;
    }
    if (entry.depth > MAX_DEPTH) {
      truncated = true;
      gaps.add(`Depth cap ${MAX_DEPTH}: unvisited ${entry.url}`);
      return;
    }
    if (queue.length >= MAX_QUEUE) {
      truncated = true;
      gaps.add(`Discovery queue cap ${MAX_QUEUE}: additional URLs omitted`);
      return;
    }
    scheduled.add(entry.url);
    queue.push(entry);
  };
  while (cursor < queue.length && pagesVisited < MAX_PAGES) {
    const admission = run.limits.admitWork();
    if (!admission.admitted) {
      gaps.add(`Crawl stopped: ${admission.reason}`);
      truncated = true;
      break;
    }
    const item = queue[cursor];
    if (item === undefined) break;
    let lease;
    try {
      lease = await run.scheduler.acquire({ workClass: "general", signal: run.limits.signal, waitTimeoutMs: Math.max(1, run.limits.msUntilExecutionDeadline()) });
    } catch (error) {
      gaps.add(`Crawl browser slot unavailable: ${error instanceof Error ? error.message : String(error)}`);
      truncated = true;
      break;
    }
    cursor++;
    let sessionId: string | null = null;
    let closePromise: Promise<void> | null = null;
    const closeSession = (): Promise<void> => {
      if (sessionId === null) return Promise.resolve();
      if (closePromise === null) {
        const closingId = sessionId;
        closePromise = sessions.close(closingId).then(() => undefined).finally(() => executor.forget({ sessionId: closingId }));
        // Abort listeners cannot return promises. Cleanup below still awaits the original rejection.
        void closePromise.catch(() => undefined);
      }
      return closePromise;
    };
    const onAbort = (): void => { void closeSession(); };
    run.limits.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const attemptId = `page-${String(pagesVisited + 1).padStart(3, "0")}-${randomUUID().slice(0, 8)}`;
      const session = await sessions.open({
        runId: run.config.runId, attemptId, executionKey: null, targetInstance: "dev",
        baseUrl: run.config.appUrl, profile, fixture: { declared: false },
        targetMode: run.config.targetMode, allowWrites: run.config.allowWrites,
      });
      sessionId = session.sessionId;
      if (!run.limits.admitWork().admitted) {
        onAbort();
        truncated = true;
        gaps.add(`Crawl stopped before navigation at ${item.url}: run stopped or deadline passed`);
        break;
      }
      pagesVisited++;
      const result = await executor.execute({
        session, paths: run.paths,
        identity: { runId: run.config.runId, agent: "runner", scenarioId: null, executionKey: null, scenarioKey: null, purpose: "map", attemptId, bugId: undefined, targetInstance: "dev", inRepro: false },
        action: { kind: "open", path: item.url, instruction: item.kind === "sitemap" ? "Read same-origin sitemap for route discovery" : "Load same-origin page for route discovery" },
        caller: { modelLabel: null, usage: { inputTokens: null, outputTokens: null, costUsd: null } },
        actionTimeoutMs: Math.max(1, Math.min(run.limits.limits.actionTimeoutMs, run.limits.msUntilExecutionDeadline())),
        canonicalBaseUrl: run.config.appUrl, settle: "full",
      }).catch((error: unknown) => { throw new MapEvidenceError(`Required P4 step evidence failed: ${String(error)}`, { cause: error }); });
      if (!result.entry.navigationSucceeded || result.entry.currentUrl === null || result.entry.errorText !== null) {
        gaps.add(`Unresolved crawl URL ${item.url}: ${result.entry.errorText ?? "navigation did not succeed"}`);
        continue;
      }
      const loadedUrl = canonicalCrawlUrl({ href: result.entry.currentUrl, baseUrl: startUrl, origin });
      if (loadedUrl === null) {
        gaps.add(`Navigation did not resolve on configured origin: ${item.url}`);
        continue;
      }
      if (!run.limits.admitWork().admitted) {
        truncated = true;
        gaps.add(`Crawl stopped after loading ${item.url}; link discovery incomplete`);
        break;
      }
      const documentLinks: DocumentLinks = await session.page.evaluate((limit: number) => {
        const locations = Array.from(document.getElementsByTagNameNS("*", "loc"));
        const sitemap = document.getElementsByTagNameNS("*", "urlset").length > 0 || document.getElementsByTagNameNS("*", "sitemapindex").length > 0;
        const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]:not([download])"));
        return {
          links: anchors.slice(0, limit).map((anchor) => anchor.href),
          sitemapUrls: locations.filter((location) => location.parentElement?.localName === "url").slice(0, limit).map((location) => location.textContent?.trim() ?? ""),
          sitemapIndexes: locations.filter((location) => location.parentElement?.localName === "sitemap").slice(0, limit).map((location) => location.textContent?.trim() ?? ""),
          sitemap, clipped: anchors.length > limit || locations.length > limit,
        };
      }, MAX_LINKS_PER_DOCUMENT);
      if (documentLinks.clipped) {
        truncated = true;
        gaps.add(`Document link cap ${MAX_LINKS_PER_DOCUMENT}: discovery incomplete at ${loadedUrl}`);
      }
      if (item.kind === "sitemap" && !documentLinks.sitemap) {
        gaps.add(`Sitemap absent or unsupported at ${loadedUrl}; only XML urlset/sitemapindex is supported`);
        continue;
      }
      if (item.kind === "page" && !documentLinks.sitemap) pages.set(loadedUrl, { url: loadedUrl, depth: item.depth });
      for (const href of [...documentLinks.links, ...documentLinks.sitemapUrls]) {
        const url = canonicalCrawlUrl({ href, baseUrl: loadedUrl, origin });
        if (url !== null) enqueue({ url, depth: item.depth + 1, kind: "page" });
      }
      for (const href of documentLinks.sitemapIndexes) {
        const url = canonicalCrawlUrl({ href, baseUrl: loadedUrl, origin });
        if (url !== null) enqueue({ url, depth: item.depth + 1, kind: "sitemap" });
        else gaps.add("Sitemap contains off-origin or unsupported child sitemap; skipped");
      }
    } catch (error) {
      // A log failure is fatal: do not return a successful map without its required evidence.
      if (error instanceof MapEvidenceError) throw error;
      truncated = true;
      gaps.add(`Unresolved crawl URL ${item.url}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      run.limits.signal.removeEventListener("abort", onAbort);
      try { await closeSession(); }
      finally { lease.release(); }
    }
  }
  if (cursor < queue.length) {
    truncated = true;
    gaps.add(`Crawl incomplete: ${pagesVisited >= MAX_PAGES ? `page cap ${MAX_PAGES}` : "stopped"}; ${queue.length - cursor} queued URLs unvisited`);
    for (const item of queue.slice(cursor)) gaps.add(`Unvisited ${item.kind} at depth ${item.depth}: ${item.url}`);
  }
  return { pages: [...pages.values()], pagesVisited, truncated, gaps: [...gaps].sort() };
}
