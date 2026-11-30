import type { BrowserContext, Request, Route } from "playwright";
import type { FixtureDeclaration, RunConfig, TargetMode } from "@sentra/contracts";
import { redactUrl } from "./redact";

export type PolicyDenialReason =
  | "public-write"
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

export interface TargetPolicy {
  targetMode?: TargetMode | undefined;
  allowWrites?: boolean | undefined;
  /** Local mode: origins reachable besides the target origin. */
  extraOrigins?: readonly string[] | undefined;
  /** Local mode: writes to allowed origins pass without a fixture. */
  allowLocalWrites?: boolean | undefined;
}

export type RunTargetPolicy = Pick<RunConfig, "targetMode" | "allowWrites" | "extraOrigins" | "allowLocalWrites">;

export function targetPolicyOf(config: RunConfig): RunTargetPolicy {
  return { targetMode: config.targetMode, allowWrites: config.allowWrites, extraOrigins: config.extraOrigins, allowLocalWrites: config.allowLocalWrites };
}

export interface AllowedOriginCheck {
  origin: string;
  targetOrigin: string;
  extraOrigins?: readonly string[] | undefined;
}

export function isAllowedLocalOrigin({ origin, targetOrigin, extraOrigins }: AllowedOriginCheck): boolean {
  return origin === targetOrigin || (extraOrigins ?? []).includes(origin);
}

/** Prefix of the BLOCKED reason when a local run denied a same-origin write (no fixture declared). */
export const LOCAL_WRITE_DENIED = "same-origin mutation denied without a declared fixture";
export const PUBLIC_WRITE_BLOCKED = "blocked: write prevented on a live site (pass --allow-writes to permit)";

export interface EvaluateRequestParams extends TargetPolicy {
  navigation?: boolean;
  url: string;
  method: string;
  targetOrigin: string;
  fixture: FixtureDeclaration;
}

export interface InstallNetworkPolicyParams extends TargetPolicy {
  context: BrowserContext;
  targetOrigin: string;
  fixture: FixtureDeclaration;
  now?: () => Date;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const INERT_SCHEMES = new Set(["data:", "blob:", "about:"]);

export { BOT_PROTECTION_MESSAGE, isBotProtection, isLocalOrPrivateHost } from "@sentra/contracts";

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
 * Pure policy decision. Local mode: only the target origin and the run's extra origins are reachable, and
 * mutating methods need `allowLocalWrites` or a declared disposable fixture listing the exact method and path.
 * Public mode: third-party subresources pass untouched, third-party navigations are denied and same-origin
 * writes are blocked unless the run explicitly allowed writes.
 */
export function evaluateRequest({ url, method, targetOrigin, fixture, targetMode, allowWrites, extraOrigins, allowLocalWrites, navigation }: EvaluateRequestParams): PolicyDecision {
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
  if (targetMode === "public") {
    if (parsed.origin !== targetOrigin) return navigation ? { allowed: false, reason: "off-origin" } : { allowed: true };
    if (SAFE_METHODS.has(method.toUpperCase()) || allowWrites === true) return { allowed: true };
    return { allowed: false, reason: "public-write" };
  }
  if (!isAllowedLocalOrigin({ origin: parsed.origin, targetOrigin, extraOrigins })) {
    return { allowed: false, reason: "off-origin" };
  }
  if (SAFE_METHODS.has(method.toUpperCase()) || allowLocalWrites === true) {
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
      (url) => params.targetMode === "public"
        ? toHttpOrigin(url) !== params.targetOrigin
        : !isAllowedLocalOrigin({ origin: toHttpOrigin(url), targetOrigin: params.targetOrigin, extraOrigins: params.extraOrigins }),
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
      targetMode: this.params.targetMode,
      allowWrites: this.params.allowWrites,
      extraOrigins: this.params.extraOrigins,
      allowLocalWrites: this.params.allowLocalWrites,
      navigation: request.isNavigationRequest(),
    });
    if (decision.allowed) {
      // Public mode: the browser handles the request untouched. Third-party requests are never fetched,
      // inspected or aborted here; only the same-origin write guard above may deny one.
      if (this.params.targetMode === "public") {
        await route.fallback().catch(ignoreClosedTarget);
      } else {
        await route.continue().catch(ignoreClosedTarget);
      }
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
