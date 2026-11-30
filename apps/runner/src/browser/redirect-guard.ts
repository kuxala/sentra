import type { BrowserContext, CDPSession, Page } from "playwright";
import type { FixtureDeclaration } from "@sentra/contracts";
import { evaluateRequest } from "./network-policy";
import type { NetworkPolicy, TargetPolicy } from "./network-policy";

export interface InstallRedirectGuardParams extends TargetPolicy {
  context: BrowserContext;
  /** CDP session of the execution's primary page. */
  cdp: CDPSession;
  primaryPage: Page;
  policy: NetworkPolicy;
  targetOrigin: string;
  fixture: FixtureDeclaration;
}

/**
 * Playwright's `context.route` sees the first hop of a request but not the redirect hops that follow
 * (verified on 1.65.1 / Chromium 159: a 302 to another origin was followed without a route call). So:
 * - primary page: a CDP request-stage Fetch guard pauses every hop and fails an off-origin redirect hop
 *   before it is sent;
 * - popups and extra pages: no per-page guard is possible before their first request, so an off-origin
 *   redirect hop is recorded as `off-origin-redirect-detected` and the page is closed. Shaped/CPU profiles
 *   already close extra pages and record `unshaped-page`.
 */
export async function installRedirectGuard(params: InstallRedirectGuardParams): Promise<void> {
  const { context, cdp, primaryPage, policy, targetOrigin, fixture } = params;

  cdp.on("Fetch.requestPaused", (event) => {
    const isRedirectHop = event.redirectedRequestId !== undefined;
    const decision = isRedirectHop
      ? evaluateRequest({ url: event.request.url, method: event.request.method, targetOrigin, fixture, targetMode: params.targetMode, allowWrites: params.allowWrites, extraOrigins: params.extraOrigins, allowLocalWrites: params.allowLocalWrites, navigation: event.resourceType === "Document" })
      : ({ allowed: true } as const);
    if (decision.allowed) {
      void cdp.send("Fetch.continueRequest", { requestId: event.requestId }).catch(() => undefined);
      return;
    }
    policy.record({ method: event.request.method, url: event.request.url, reason: decision.reason === "public-write" ? decision.reason : "off-origin-redirect" });
    void cdp
      .send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" })
      .catch(() => undefined);
  });
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });

  context.on("request", (request) => {
    if (request.redirectedFrom() === null) {
      return;
    }
    const frame = request.frame();
    const page = frame === null ? null : frame.page();
    if (page === primaryPage) {
      return;
    }
    const decision = evaluateRequest({ url: request.url(), method: request.method(), targetOrigin, fixture, targetMode: params.targetMode, allowWrites: params.allowWrites, extraOrigins: params.extraOrigins, allowLocalWrites: params.allowLocalWrites, navigation: request.isNavigationRequest() });
    if (!decision.allowed && page !== null) {
      policy.record({ method: request.method(), url: request.url(), reason: decision.reason === "public-write" ? decision.reason : "off-origin-redirect-detected" });
      void page.close().catch(() => undefined);
    }
  });
}
