import type { APIRequestContext, Page, Response } from "playwright";
import type { ConditionEvent, ObservedError, PlanExecution, ScenarioAction, ScenarioOutcome } from "@sentra/contracts";
import type { ActiveRunView } from "../run/run-manager";
import { runGeometryChecks } from "../visual/checks";
import type { RawGeometryIssue } from "../visual/checks";
import type { ExecutionSession } from "./execution-session";
import type { StepExecutor, StepIdentity } from "./execute-step";

/**
 * Read-only generated auto-check of one discovered route: open it, then assert the main-document status,
 * uncaught errors, layout geometry, loaded images and same-origin links. Two step-log lines (open, snapshot)
 * carry the evidence. All checks are passive GETs; nothing is written.
 */

const MAX_CHECKED_LINKS = 20;
const LINK_TIMEOUT_MS = 5_000;
const MAX_LISTED_ITEMS = 3;
const MAX_IMAGES = 200;
const IGNORED_ERROR_PREFIX = "Failed to load resource";

const NO_USAGE = { inputTokens: null, outputTokens: null, costUsd: null } as const;

export interface AutoCheckImageState {
  src: string;
  complete: boolean;
  naturalWidth: number;
}

export interface AutoCheckLinkResult {
  url: string;
  /** Null when the request threw; `error` then carries the message. */
  status: number | null;
  error: string | null;
}

/** Everything the checks observed; pure input for `summarizeAutoChecks`. */
export interface AutoCheckEvidence {
  path: string;
  status: number | null;
  errors: ObservedError[];
  issues: RawGeometryIssue[];
  images: AutoCheckImageState[];
  links: AutoCheckLinkResult[];
}

export interface AutoCheckSummary {
  status: "PASS" | "FAIL";
  observed: string;
  reasons: string[];
}

export type AutoCheckOutcome = Omit<ScenarioOutcome, "attemptId">;

export interface CollectLinksParams {
  hrefs: string[];
  currentUrl: string;
  limit: number;
}

export interface OpenPathParams {
  url: string;
}

export interface RunAutoCheckParams {
  execution: PlanExecution;
  session: ExecutionSession;
  executor: StepExecutor;
  run: ActiveRunView;
  identity: StepIdentity;
  actionTimeoutMs: number;
}

export interface FetchLinkStatusParams {
  request: APIRequestContext;
  url: string;
}

function listSome({ values }: { values: string[] }): string {
  const listed = values.slice(0, MAX_LISTED_ITEMS).join(", ");
  return values.length > MAX_LISTED_ITEMS ? `${listed} (+${values.length - MAX_LISTED_ITEMS} more)` : listed;
}

/** Uncaught page/console errors that are neither injected faults nor browser resource-load noise. */
function productErrors({ errors }: { errors: ObservedError[] }): ObservedError[] {
  return errors.filter(
    (error) =>
      (error.kind === "page" || error.kind === "console") &&
      !error.injected &&
      !error.text.startsWith(IGNORED_ERROR_PREFIX),
  );
}

function brokenImages({ images }: { images: AutoCheckImageState[] }): AutoCheckImageState[] {
  return images.filter((image) => !image.complete || image.naturalWidth === 0);
}

function failedLinks({ links }: { links: AutoCheckLinkResult[] }): AutoCheckLinkResult[] {
  return links.filter((link) => link.status === null || link.status >= 400);
}

function describeLinkFailure({ link }: { link: AutoCheckLinkResult }): string {
  return link.status === null ? `GET ${link.url} ${link.error ?? "failed"}` : `GET ${link.url} ${link.status}`;
}

/** Deterministic verdict and message from the collected evidence. */
export function summarizeAutoChecks({ evidence }: { evidence: AutoCheckEvidence }): AutoCheckSummary {
  const reasons: string[] = [];
  if (evidence.status === null) {
    reasons.push(`no HTTP status for ${evidence.path}`);
  } else if (evidence.status >= 400) {
    reasons.push(`HTTP ${evidence.status} for ${evidence.path}`);
  }
  const errors = productErrors({ errors: evidence.errors });
  if (errors.length > 0) {
    reasons.push(`${errors.length} console/page errors: ${listSome({ values: errors.map((error) => error.text) })}`);
  }
  if (evidence.issues.length > 0) {
    reasons.push(`layout issues: ${listSome({ values: evidence.issues.map((issue) => `${issue.kind} ${issue.selector}`) })}`);
  }
  const images = brokenImages({ images: evidence.images });
  if (images.length > 0) {
    reasons.push(`broken images: ${listSome({ values: images.map((image) => image.src) })}`);
  }
  const links = failedLinks({ links: evidence.links });
  if (links.length > 0) {
    reasons.push(`broken links: ${listSome({ values: links.map((link) => describeLinkFailure({ link })) })}`);
  }
  if (reasons.length > 0) {
    return { status: "FAIL", observed: `FAIL: ${reasons.join("; ")}`, reasons };
  }
  return {
    status: "PASS",
    observed: `PASS: auto-check ${evidence.path}: status ${String(evidence.status)}, no console errors, no layout issues, images loaded, ${evidence.links.length}/${evidence.links.length} links OK`,
    reasons,
  };
}

/**
 * Same-origin HTTP(S) links of the page, deduplicated, minus the current URL and fragment-only targets,
 * capped so a link-heavy page stays bounded. Third-party links are never requested.
 */
export function collectSameOriginLinks({ hrefs, currentUrl, limit }: CollectLinksParams): string[] {
  let current: URL;
  try {
    current = new URL(currentUrl);
  } catch {
    return [];
  }
  if (current.protocol !== "http:" && current.protocol !== "https:") {
    return [];
  }
  const currentKey = new URL(current.href);
  currentKey.hash = "";
  const seen = new Set<string>([currentKey.href]);
  const links: string[] = [];
  for (const href of hrefs) {
    if (links.length >= limit) {
      break;
    }
    let resolved: URL;
    try {
      resolved = new URL(href, current);
    } catch {
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      continue;
    }
    if (resolved.origin !== current.origin) {
      continue;
    }
    resolved.hash = "";
    if (seen.has(resolved.href)) {
      continue;
    }
    seen.add(resolved.href);
    links.push(resolved.href);
  }
  return links;
}

/** The auto-check URL as an `open` path, so the step executor resolves it against the session's transport origin. */
export function openPathFor({ url }: OpenPathParams): string {
  const target = new URL(url);
  return `${target.pathname}${target.search}`;
}

export async function fetchLinkStatus({ request, url }: FetchLinkStatusParams): Promise<AutoCheckLinkResult> {
  try {
    const response = await request.get(url, { timeout: LINK_TIMEOUT_MS, failOnStatusCode: false });
    return { url, status: response.status(), error: null };
  } catch (error) {
    const message = error instanceof Error ? (error.message.split("\n")[0] ?? error.name) : String(error);
    return { url, status: null, error: message };
  }
}

interface DocumentStatusListener {
  status(): number | null;
  stop(): void;
}

/** Installed before the open, so the final main-frame navigation response is seen even when `goto` is hidden. */
function captureDocumentStatus({ page }: { page: Page }): DocumentStatusListener {
  let seen: number | null = null;
  const mainFrame = page.mainFrame();
  const onResponse = (response: Response): void => {
    if (!response.request().isNavigationRequest() || response.frame() !== mainFrame) {
      return;
    }
    seen = response.status();
  };
  page.on("response", onResponse);
  return { status: () => seen, stop: () => page.off("response", onResponse) };
}

const NAVIGATION_STATUS_SCRIPT = `(() => { const entry = performance.getEntriesByType("navigation")[0]; return entry && typeof entry.responseStatus === "number" && entry.responseStatus > 0 ? entry.responseStatus : null; })()`;

async function navigationResponseStatus({ page }: { page: Page }): Promise<number | null> {
  const value: unknown = await page.evaluate(NAVIGATION_STATUS_SCRIPT).catch(() => null);
  return typeof value === "number" ? value : null;
}

const HREF_SCRIPT = `(() => Array.from(document.querySelectorAll("a[href]"), (anchor) => anchor.href).slice(0, 500))()`;

async function collectHrefs({ page }: { page: Page }): Promise<string[]> {
  const value: unknown = await page.evaluate(HREF_SCRIPT);
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : [];
}

const IMAGE_STATE_SCRIPT = `(() => Array.from(document.images, (image) => ({ src: image.currentSrc || image.src, complete: image.complete, naturalWidth: image.naturalWidth })).slice(0, ${MAX_IMAGES}))()`;

function isImageState(value: unknown): value is AutoCheckImageState {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.src === "string" && typeof record.complete === "boolean" && typeof record.naturalWidth === "number";
}

async function collectImages({ page }: { page: Page }): Promise<AutoCheckImageState[]> {
  const value: unknown = await page.evaluate(IMAGE_STATE_SCRIPT);
  return Array.isArray(value) ? value.filter(isImageState) : [];
}

function expectedInjectionIds({ events }: { events: ConditionEvent[] }): string[] {
  return events.filter((event) => event.origin === "expected-injection" && event.firedAt !== null).map((event) => event.id);
}

function unshapedPageEventIds({ events }: { events: ConditionEvent[] }): string[] {
  return events.filter((event) => event.condition === "unshaped-page").map((event) => event.id);
}

function blocked({ execution, reason }: { execution: PlanExecution; reason: string }): AutoCheckOutcome {
  return {
    executionKey: execution.executionKey,
    status: "BLOCKED",
    observed: `BLOCKED: ${reason}`,
    firedConditionIds: [],
    blockedReason: reason,
    unshapedPageEventIds: [],
  };
}

/**
 * Open the auto-check URL through the step executor (one step-log line + screenshot), run the passive
 * checks, then take a final snapshot so the checks leave a second line. Thrown errors are infrastructure,
 * never product findings.
 */
export async function runAutoCheck(params: RunAutoCheckParams): Promise<AutoCheckOutcome> {
  const { execution, session, executor, run, identity, actionTimeoutMs } = params;
  const autoCheck = execution.autoCheck;
  if (autoCheck === undefined) {
    return blocked({ execution, reason: "auto-check requires execution.autoCheck.url" });
  }
  const common = {
    session,
    paths: run.paths,
    identity,
    caller: { modelLabel: null, usage: { ...NO_USAGE } },
    actionTimeoutMs,
    canonicalBaseUrl: run.config.appUrl,
    settle: "full",
  } as const;
  try {
    const path = openPathFor({ url: autoCheck.url });
    const documentStatus = captureDocumentStatus({ page: session.page });
    const openAction: ScenarioAction = { kind: "open", path, instruction: `auto-check open ${path}` };
    let openEntry;
    try {
      openEntry = (await executor.execute({ ...common, action: openAction })).entry;
    } finally {
      documentStatus.stop();
    }
    const status = documentStatus.status() ?? (await navigationResponseStatus({ page: session.page }));
    const geometry = await runGeometryChecks({ page: session.page });
    const images = await collectImages({ page: session.page });
    const hrefs = await collectHrefs({ page: session.page });
    const linkTargets = collectSameOriginLinks({ hrefs, currentUrl: session.page.url(), limit: MAX_CHECKED_LINKS });
    const links = await Promise.all(
      linkTargets.map((url) => fetchLinkStatus({ request: session.context.request, url })),
    );
    const snapshotAction: ScenarioAction = { kind: "snapshot", instruction: "auto-check snapshot" };
    await executor.execute({ ...common, action: snapshotAction });

    const summary = summarizeAutoChecks({
      evidence: { path, status, errors: openEntry.errors, issues: geometry.issues, images, links },
    });
    const events = session.conditionEvents();
    return {
      executionKey: execution.executionKey,
      status: summary.status,
      observed: summary.observed,
      firedConditionIds: expectedInjectionIds({ events }),
      blockedReason: null,
      unshapedPageEventIds: unshapedPageEventIds({ events }),
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return blocked({ execution, reason: `infrastructure error: ${reason ?? "unknown"}` });
  }
}
