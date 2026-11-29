import type { BrowserContext, Request, Route } from "playwright";
import type { ApiRule, ConditionKind, FixtureDeclaration, RelativeRequestMatch, TargetMode } from "@sentra/contracts";
import type { ConditionEventRecorder } from "./condition-events";
import { ignoreClosedTarget } from "./network-policy";
import type { TriggerHub } from "./triggers";

export class FixtureRequiredError extends Error {
  constructor() {
    super("API fault rules run only on a declared run-owned disposable fixture");
    this.name = "FixtureRequiredError";
  }
}

export interface ApiFaultRuleStatus {
  ruleId: string;
  armed: boolean;
  occurrencesSeen: number;
  fired: boolean;
}

export interface InstallApiFaultsParams {
  targetMode?: TargetMode | undefined;
  targetOrigin?: string;
  context: BrowserContext;
  rules: readonly ApiRule[];
  fixture: FixtureDeclaration;
  recorder: ConditionEventRecorder;
  triggers: TriggerHub;
  now?: () => number;
}

interface RuleState {
  rule: ApiRule;
  eventId: string;
  armed: boolean;
  occurrencesSeen: number;
  fired: boolean;
}

/** Whether a request is one the rule's method + relative path selects. Query strings are ignored. */
export function matchesRequest({
  match,
  method,
  url,
}: {
  match: RelativeRequestMatch;
  method: string;
  url: string;
}): boolean {
  return match.method === method.toUpperCase() && new URL(url).pathname === match.relativePath;
}

function conditionKindFor(rule: ApiRule): ConditionKind {
  switch (rule.fault.kind) {
    case "delay":
      return "api-delay";
    case "application-timeout":
      return "api-timeout";
    case "http-error":
      return "api-http-error";
  }
}

function targetDelayMs(rule: ApiRule): number {
  switch (rule.fault.kind) {
    case "delay":
      return rule.fault.delayMs;
    case "application-timeout":
      return rule.fault.holdMs;
    case "http-error":
      return 0;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Context-scoped fixture faults. Matching is exact: method, relative path and the n-th occurrence counted
 * from the moment the rule is armed. Delays and holds end in `fallback()` so the origin policy still decides;
 * fulfilled errors are never forwarded to the server. Never leaks to another context.
 */
export class ApiFaultController {
  private readonly states: RuleState[];
  private readonly injectedRequests = new WeakSet<Request>();
  private readonly injectedUrls = new Set<string>();
  private active = true;
  private readonly routeHandler = (route: Route): Promise<void> => this.handle(route);
  private readonly now: () => number;

  private constructor(private readonly params: InstallApiFaultsParams) {
    this.now = params.now ?? Date.now;
    this.states = params.rules.map((rule) => ({
      rule,
      eventId: params.recorder.schedule({
        condition: conditionKindFor(rule),
        trigger: rule.trigger,
        measurements:
          rule.fault.kind === "http-error" ? [] : [{ metric: "delay-ms", target: targetDelayMs(rule), observed: null }],
        origin: "expected-injection",
      }),
      armed: false,
      occurrencesSeen: 0,
      fired: false,
    }));
  }

  static async install(params: InstallApiFaultsParams): Promise<ApiFaultController> {
    if (params.rules.length > 0 && !params.fixture.declared && params.targetMode !== "public") {
      throw new FixtureRequiredError();
    }
    const controller = new ApiFaultController(params);
    for (const state of controller.states) {
      params.triggers.onTrigger({
        trigger: state.rule.trigger,
        callback: () => {
          state.armed = true;
        },
      });
    }
    if (controller.states.length > 0) {
      await params.context.route("**/*", controller.routeHandler);
    }
    return controller;
  }

  status(): ApiFaultRuleStatus[] {
    return this.states.map(({ rule, armed, occurrencesSeen, fired }) => ({
      ruleId: rule.id,
      armed,
      occurrencesSeen,
      fired,
    }));
  }

  isInjectedRequest(request: Request): boolean {
    return this.injectedRequests.has(request);
  }

  isInjectedUrl(url: string): boolean {
    return this.injectedUrls.has(url);
  }

  /** Stops matching and closes the lifecycle of every rule. Safe to call twice. */
  async reset(): Promise<void> {
    if (!this.active) {
      return;
    }
    this.active = false;
    for (const state of this.states) {
      if (state.fired) {
        this.params.recorder.markRestored(state.eventId);
      } else {
        this.params.recorder.markNotRequired(state.eventId);
      }
    }
    await this.params.context.unroute("**/*", this.routeHandler).catch(ignoreClosedTarget);
  }

  private async handle(route: Route): Promise<void> {
    const request = route.request();
    const state = this.active ? this.select(request) : undefined;
    if (state === undefined) {
      await route.fallback().catch(ignoreClosedTarget);
      return;
    }
    await this.apply({ state, route, request });
  }

  private select(request: Request): RuleState | undefined {
    if (this.params.targetMode === "public" && new URL(request.url()).origin !== this.params.targetOrigin) return undefined;
    for (const state of this.states) {
      if (!state.armed || state.fired || !matchesRequest({ match: state.rule.match, method: request.method(), url: request.url() })) {
        continue;
      }
      state.occurrencesSeen += 1;
      if (state.occurrencesSeen === state.rule.match.occurrence) {
        return state;
      }
    }
    return undefined;
  }

  private async apply({ state, route, request }: { state: RuleState; route: Route; request: Request }): Promise<void> {
    const { fault } = state.rule;
    state.fired = true;
    this.injectedRequests.add(request);
    this.injectedUrls.add(request.url());
    const startedAt = this.now();
    this.params.recorder.markFired(state.eventId, { requestMatch: state.rule.match });
    if (fault.kind === "http-error") {
      await route
        .fulfill({ status: fault.status, contentType: "text/plain", body: fault.body ?? "" })
        .catch(ignoreClosedTarget);
      return;
    }
    await sleep(fault.kind === "delay" ? fault.delayMs : fault.holdMs);
    this.params.recorder.markFired(state.eventId, {
      requestMatch: state.rule.match,
      measurements: [{ metric: "delay-ms", target: targetDelayMs(state.rule), observed: this.now() - startedAt }],
    });
    await route.fallback().catch(ignoreClosedTarget);
  }
}
