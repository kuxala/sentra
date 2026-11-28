import type { BrowserContext, Request, Route } from "playwright";
import type { FixtureDeclaration } from "@sentra/contracts";
import { redactUrl } from "./redact";

export type PolicyDenialReason =
  | "off-origin"
  | "unsupported-scheme"
  | "mutation-not-allowed"
  | "off-origin-websocket"
  /** Redirect hop to another origin, stopped before it was sent (primary page, CDP request-stage guard). */
  | "off-origin-redirect"
  /** Redirect hop on a popup/extra page, seen after the browser issued it; not preventable per page target. */
  | "off-origin-redirect-detected";

export interface PolicyDenial {
  at: string;
  method: string;
  /** Redacted: no userinfo, no sensitive query values, no fragment. */
  url: string;
  reason: PolicyDenialReason;
}

export type PolicyDecision = { allowed: true } | { allowed: false; reason: PolicyDenialReason };

export interface EvaluateRequestParams {
  url: string;
  method: string;
  targetOrigin: string;
  fixture: FixtureDeclaration;
}

export interface InstallNetworkPolicyParams {
  context: BrowserContext;
  targetOrigin: string;
  fixture: FixtureDeclaration;
  now?: () => Date;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const INERT_SCHEMES = new Set(["data:", "blob:", "about:"]);

/** Loopback, RFC 1918 and `localhost` names. The runner never drives a public app. */
export function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1") {
    return true;
  }
  const octets = host.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  const [first = 0, second = 0] = octets;
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
}

function toHttpOrigin(url: URL): string {
  if (url.protocol === "ws:") {
    return `http://${url.host}`;
  }
  if (url.protocol === "wss:") {
    return `https://${url.host}`;
  }
  return url.origin;
}

/**
 * Pure policy decision. Only the target origin is reachable. Same-origin mutating methods need a
 * declared disposable fixture that lists the exact method and path; real apps are read-only.
 */
export function evaluateRequest({ url, method, targetOrigin, fixture }: EvaluateRequestParams): PolicyDecision {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { allowed: false, reason: "unsupported-scheme" };
  }
  if (INERT_SCHEMES.has(parsed.protocol)) {
    return { allowed: true };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { allowed: false, reason: "unsupported-scheme" };
  }
  if (parsed.origin !== targetOrigin) {
    return { allowed: false, reason: "off-origin" };
  }
  if (SAFE_METHODS.has(method.toUpperCase())) {
    return { allowed: true };
  }
  const allowed =
    fixture.declared &&
    fixture.allowedMutations.some(
      (rule) => rule.method === method.toUpperCase() && rule.relativePath === parsed.pathname,
    );
  return allowed ? { allowed: true } : { allowed: false, reason: "mutation-not-allowed" };
}

/** Context-scoped origin restriction: navigations, subresources, redirects, popups and WebSockets. */
export class NetworkPolicy {
  private readonly recorded: PolicyDenial[] = [];
  private readonly deniedRequests = new WeakSet<Request>();

  private constructor(
    private readonly params: InstallNetworkPolicyParams,
    private readonly now: () => Date,
  ) {}

  static async install(params: InstallNetworkPolicyParams): Promise<NetworkPolicy> {
    const policy = new NetworkPolicy(params, params.now ?? (() => new Date()));
    await params.context.route("**/*", (route) => policy.handle(route));
    await params.context.routeWebSocket(
      (url) => toHttpOrigin(url) !== params.targetOrigin,
      (socket) => {
        policy.record({ method: "GET", url: socket.url(), reason: "off-origin-websocket" });
        void socket.close({ code: 1008, reason: "blocked by sentra network policy" });
      },
    );
    return policy;
  }

  denials(): PolicyDenial[] {
    return [...this.recorded];
  }

  isDenied(request: Request): boolean {
    return this.deniedRequests.has(request);
  }

  private async handle(route: Route): Promise<void> {
    const request = route.request();
    const decision = evaluateRequest({
      url: request.url(),
      method: request.method(),
      targetOrigin: this.params.targetOrigin,
      fixture: this.params.fixture,
    });
    if (decision.allowed) {
      await route.continue().catch(ignoreClosedTarget);
      return;
    }
    this.deniedRequests.add(request);
    this.record({ method: request.method(), url: request.url(), reason: decision.reason });
    await route.abort("blockedbyclient").catch(ignoreClosedTarget);
  }

  /** Used by the redirect guard: a hop Playwright's route handler never sees. */
  record({ method, url, reason }: Pick<PolicyDenial, "method" | "reason"> & { url: string }): void {
    this.recorded.push({ at: this.now().toISOString(), method, url: redactUrl(url), reason });
  }
}

/** A page or context closing mid-request is normal during cleanup; anything else is logged, not hidden. */
export function ignoreClosedTarget(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  if (!/closed|disposed|already handled|aborted/i.test(message)) {
    console.error(`[runner] route handling failed: ${message}`);
  }
}
