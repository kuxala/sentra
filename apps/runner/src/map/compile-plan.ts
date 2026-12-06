import { createHash } from "node:crypto";
import type {
  ActionTarget,
  BuiltInProfileId,
  ConditionTrigger,
  DroppedHandTest,
  ExecutionSupport,
  ExpectedResult,
  FixtureRequirement,
  HandStep,
  HandTarget,
  HandTestFile,
  LogicalScenario,
  PlanExecution,
  PlanFlow,
  ProfileAssessment,
  ProfilesDocument,
  Route,
  RouteMap,
  RunConfig,
  ScenarioAction,
  ScenarioPlan,
} from "@sentra/contracts";
import { isScenarioKey } from "@sentra/contracts";
import { stableStringify } from "../browser/profiles";
import { resolveTargetApp } from "../browser/target-app";
import type { LoginAvailability } from "../run/repo-config";
import { planExecutionIssues } from "./scenario-plan";

/** Hand-written tests -> `plan.json`. Pure: no I/O, no model; the caller validates the result with `validateScenarioPlan`. */

export const PROFILE_KEY_SUFFIX: Record<BuiltInProfileId, string> = {
  "desktop-baseline": "DB",
  "mobile-layout": "ML",
  "slow-connection": "SC",
  "service-failure": "SF",
  "impatient-user": "IU",
  "windows-chrome": "WC",
  "android-chrome": "AC",
};

/** Hand-written tests fail fast; a test overrides this with `timeoutMs`. Model-authored plans keep their own timings. */
const HAND_TEST_ACTION_TIMEOUT_MS = 3000;
const NORMAL_EXECUTION_TIMEOUT_MS = 60_000;
const ADVERSE_EXECUTION_TIMEOUT_MS = 90_000;

/** Auto-checks are read-only opens of discovered routes: one per route, at most this many. */
const AUTO_CHECK_ROUTE_CAP = 20;
const AUTO_CHECK_PROFILE_IDS: readonly BuiltInProfileId[] = ["desktop-baseline", "mobile-layout"];
const AUTO_CHECK_ACTION_TIMEOUT_MS = 10_000;
const AUTO_CHECK_EXECUTION_TIMEOUT_MS = 60_000;

export interface CompilePlanParams {
  tests: HandTestFile[];
  routeMap: RouteMap;
  config: RunConfig;
  profiles: ProfilesDocument;
  /** Roles the repo config can sign in; absent skips the `as` check. */
  logins?: LoginAvailability;
}

export interface CompileHandTestParams {
  test: HandTestFile;
  routeMap: RouteMap;
  config: RunConfig;
  profiles: ProfilesDocument;
  logins?: LoginAvailability;
}

export type CompilePlanResult = { ok: true; plan: ScenarioPlan; droppedTests: DroppedHandTest[] } | { ok: false; code: string; message: string };

type PlanOutcome = { ok: true; plan: ScenarioPlan } | { ok: false; code: string; message: string };

type CompileOutcome<Value> = { ok: true; value: Value } | { ok: false; code: string; message: string };

function failed({ code, message }: { code: string; message: string }): { ok: false; code: string; message: string } {
  return { ok: false, code, message };
}

function pathnameOf({ path }: { path: string }): string {
  return path.split(/[?#]/)[0] ?? path;
}

interface PathMatchParams {
  pattern: string;
  pathname: string;
}

function segmentsOf({ path }: { path: string }): string[] {
  return path.split("/").filter((segment) => segment !== "");
}

/** `:param` segments match any one segment; used only for declared routes. */
function matchesParamPattern({ pattern, pathname }: PathMatchParams): boolean {
  const patternSegments = segmentsOf({ path: pattern });
  const pathSegments = segmentsOf({ path: pathname });
  return patternSegments.length === pathSegments.length &&
    patternSegments.every((segment, index) => segment.startsWith(":") || segment === pathSegments[index]);
}

/** Length of the catch-all prefix (`/*`, `/app/*`) the path sits under; null when the pattern is not a catch-all or misses. */
function catchAllPrefixLength({ pattern, pathname }: PathMatchParams): number | null {
  if (!pattern.endsWith("*")) {
    return null;
  }
  const prefix = segmentsOf({ path: pattern.slice(0, -1) });
  const pathSegments = segmentsOf({ path: pathname });
  return prefix.every((segment, index) => segment.startsWith(":") ? pathSegments[index] !== undefined : segment === pathSegments[index])
    ? prefix.length
    : null;
}

/**
 * The route a path opens: an exact pattern or concrete URL first, then a declared `:param` pattern, then the most specific
 * catch-all (`/*`) the path sits under. Mapped dynamic patterns are otherwise matched only by their concrete URLs.
 */
interface RouteIdParams {
  path: string;
  routeMap: RouteMap;
  /** Non-default target app; only that app's routes match. Undefined matches the default app's routes. */
  app: string | undefined;
}

function routeIdFor({ path, routeMap, app }: RouteIdParams): string | null {
  const wanted = pathnameOf({ path });
  const routes = routeMap.routes.filter((candidate) => candidate.app === app);
  const exact = routes.find(
    (candidate) => candidate.pathPattern === wanted || candidate.concreteUrls.some((url) => new URL(url).pathname === wanted),
  );
  if (exact !== undefined) {
    return exact.id;
  }
  const declared = routes.find(
    (candidate) => candidate.sources.includes("declared") && matchesParamPattern({ pattern: candidate.pathPattern, pathname: wanted }),
  );
  if (declared !== undefined) {
    return declared.id;
  }
  let best: { id: string; length: number } | null = null;
  for (const candidate of routes) {
    const length = catchAllPrefixLength({ pattern: candidate.pathPattern, pathname: wanted });
    if (length !== null && (best === null || length > best.length)) {
      best = { id: candidate.id, length };
    }
  }
  return best?.id ?? null;
}

export interface WithDeclaredRoutesParams {
  routeMap: RouteMap;
  /** Paths or `:param` patterns from the walkthrough brief and steps. */
  paths: string[];
  appUrl: string;
  /** Non-default app per declared path; other paths belong to the default app at `appUrl`. */
  pathApps?: Readonly<Record<string, DeclaredPathApp>>;
}

export interface DeclaredPathApp {
  app: string;
  appUrl: string;
}

export interface DeclaredRoutesResult {
  routeMap: RouteMap;
  /** Path patterns added as `declared` routes, in input order. */
  declared: string[];
}

/** Adds every declared path no mapped route already matches as a `declared` route; mapped routes are left untouched. */
export function withDeclaredRoutes({ routeMap, paths, appUrl, pathApps = {} }: WithDeclaredRoutesParams): DeclaredRoutesResult {
  const routes: Route[] = [...routeMap.routes];
  const declared: string[] = [];
  for (const path of paths) {
    const pathPattern = pathnameOf({ path });
    const target = pathApps[path];
    if (routeIdFor({ path: pathPattern, routeMap: { ...routeMap, routes }, app: target?.app }) !== null) {
      continue;
    }
    const dynamic = /[:*?]/.test(pathPattern);
    const idInput = target === undefined ? pathPattern : `${target.app}\0${pathPattern}`;
    routes.push({
      id: `declared-${createHash("sha256").update(idInput).digest("hex").slice(0, 16)}`,
      pathPattern,
      concreteUrls: dynamic ? [] : [new URL(pathPattern, target?.appUrl ?? appUrl).href],
      sources: ["declared"],
      sourceFiles: [],
      dependencyFiles: [],
      mapping: { status: "unknown", reason: "Declared by a walkthrough brief or step; not found by the route mapper" },
      ...(target === undefined ? {} : { app: target.app }),
    });
    declared.push(pathPattern);
  }
  return { routeMap: { ...routeMap, routes }, declared };
}

function flowNameFor({ path }: { path: string }): string {
  const name = pathnameOf({ path })
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return name === "" ? "home" : name.toLowerCase();
}

function selectorFor({ testId }: { testId: string }): string {
  return `[data-testid="${testId.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`;
}

function targetFor({ target }: { target: string | HandTarget }): ActionTarget {
  if (typeof target === "string") {
    return { by: "selector", value: selectorFor({ testId: target }) };
  }
  if ("label" in target) {
    return { by: "label", value: target.label };
  }
  if ("placeholder" in target) {
    return { by: "placeholder", value: target.placeholder };
  }
  if ("role" in target) {
    return { by: "role", role: target.role, value: target.name };
  }
  return { by: "text", value: target.text };
}

function describeTarget({ target }: { target: string | HandTarget }): string {
  if (typeof target === "string") {
    return target;
  }
  if ("label" in target) {
    return `label "${target.label}"`;
  }
  if ("placeholder" in target) {
    return `placeholder "${target.placeholder}"`;
  }
  if ("role" in target) {
    return `${target.role} "${target.name}"`;
  }
  return `text "${target.text}"`;
}

function expectationFor({ text }: { text: string | undefined }): Pick<Extract<ScenarioAction, { kind: "open" }>, "expectation"> {
  return text === undefined ? {} : { expectation: { kind: "text-visible", text } };
}

/** Steps without `expect` carry no expectation (the schema allows it; the step log records `expectationMet: null`). */
export function actionFor({ step }: { step: HandStep }): ScenarioAction {
  if ("open" in step) {
    return { kind: "open", path: step.open, instruction: `Open ${step.open}` };
  }
  if ("click" in step) {
    return { kind: "click", target: targetFor({ target: step.click }), instruction: `Click ${describeTarget({ target: step.click })}`, ...expectationFor({ text: step.expect }) };
  }
  if ("clickText" in step) {
    return { kind: "click", target: { by: "text", value: step.clickText }, instruction: `Click text "${step.clickText}"`, ...expectationFor({ text: step.expect }) };
  }
  if ("type" in step) {
    return { kind: "type", target: targetFor({ target: step.type }), text: step.text, instruction: `Type into ${describeTarget({ target: step.type })}`, ...expectationFor({ text: step.expect }) };
  }
  if ("press" in step) {
    return { kind: "press", key: step.press, instruction: `Press ${step.press}`, ...expectationFor({ text: step.expect }) };
  }
  if ("clickOn" in step) {
    return { kind: "click", target: { by: "described", value: step.clickOn }, instruction: `Click on ${step.clickOn}`, ...expectationFor({ text: step.expect }) };
  }
  return { kind: "check", instruction: `Text visible: ${step.expect}`, expectation: { kind: "text-visible", text: step.expect } };
}

function expectedTextsOf({ steps }: { steps: HandStep[] }): string[] {
  return [...new Set(steps.flatMap((step) => ("expect" in step && step.expect !== undefined ? [step.expect] : [])))];
}

function agentFor({ name }: { name: string }): "functional" | "chaos" | null {
  return name.startsWith("FN-") ? "functional" : name.startsWith("CH-") ? "chaos" : null;
}

function requiredTriggersOf({ profile }: { profile: PlanExecution["profile"] }): ConditionTrigger[] {
  const triggers = [
    ...(profile.network.mode === "scheduled-offline" ? [profile.network.trigger] : []),
    ...profile.apiRules.map((rule) => rule.trigger),
    ...(profile.user.kind !== "normal" ? [profile.user.trigger] : []),
  ];
  const unique = new Map(triggers.map((trigger) => [stableStringify(trigger), trigger]));
  return [...unique.values()];
}

interface CompileExecutionParams {
  test: HandTestFile;
  profileId: BuiltInProfileId;
  flow: string;
  routeIds: string[];
  agent: "functional" | "chaos";
  config: RunConfig;
  profiles: ProfilesDocument;
  /** Non-default target app; undefined runs on the run's appUrl. */
  app: string | undefined;
}

function compileExecution({ test, profileId, flow, routeIds, agent, config, profiles, app }: CompileExecutionParams): CompileOutcome<PlanExecution> {
  const where = `${test.name} on ${profileId}`;
  const entry = profiles.profiles.find((candidate) => candidate.profile.id === profileId);
  if (entry === undefined) {
    return failed({ code: "profile-not-frozen", message: `${where}: profile ${profileId} is not in this run's profiles.json` });
  }
  const { profile } = entry;
  if (profile.user.kind !== "normal") {
    return failed({
      code: "profile-not-compilable",
      message: `${where}: the ${profileId} profile needs an explicit ${profile.user.kind === "repeat-action" ? profile.user.action : profile.user.kind === "refresh-while-pending" ? "reload" : "back"} action, which hand test steps cannot express`,
    });
  }
  let fixture: FixtureRequirement = { required: false };
  if (profile.apiRules.length > 0) {
    if (config.targetMode === "public") {
      // The rules fake responses inside our own browser context, so a live site needs no disposable fixture.
      fixture = { required: false };
    } else if (!config.fixture.declared) {
      return failed({ code: "profile-not-compilable", message: `${where}: the ${profileId} profile injects API faults, which need a declared disposable fixture; this run declares none` });
    } else {
      fixture = { required: true, fixtureId: config.fixture.fixtureId, stateSeed: config.fixture.stateSeed };
    }
  }
  const adverse = profile.network.mode !== "normal" || profile.apiRules.length > 0;
  const texts = expectedTextsOf({ steps: test.steps });
  const expectedResult: ExpectedResult = adverse && texts.length > 0 ? { recovery: `Expected text visible: ${texts.map((text) => `"${text}"`).join(", ")}` } : {};
  const assessment: ProfileAssessment = entry.assessment;
  let support: ExecutionSupport = { status: "supported" };
  if (assessment.status === "rejected") {
    support = { status: "blocked", reason: `${assessment.code}: ${assessment.reason}` };
  } else if (adverse && texts.length === 0) {
    support = { status: "blocked", reason: `${profileId} needs an expected result and ${test.name} declares no expect text` };
  }
  const actions = test.steps.map((step) => actionFor({ step }));
  return {
    ok: true,
    value: {
      executionKey: `${test.name}-${PROFILE_KEY_SUFFIX[profileId]}`,
      scenarioId: test.name,
      engine: profile.engine,
      profile,
      agent,
      flow,
      setup: [],
      actions,
      checks: [],
      timings: { actionTimeoutMs: test.timeoutMs ?? HAND_TEST_ACTION_TIMEOUT_MS, executionTimeoutMs: adverse ? ADVERSE_EXECUTION_TIMEOUT_MS : NORMAL_EXECUTION_TIMEOUT_MS },
      triggers: requiredTriggersOf({ profile }),
      expectedResult,
      routeIds,
      fixture,
      support,
      ...(test.as === undefined ? {} : { as: test.as }),
      ...(app === undefined ? {} : { app }),
    },
  };
}

interface HandTestShape {
  agent: "functional" | "chaos";
  firstPath: string;
  routeIds: string[];
  app: string | undefined;
}

interface HandTestShapeParams {
  test: HandTestFile;
  routeMap: RouteMap;
  config: RunConfig;
  logins: LoginAvailability | undefined;
}

/** A `clickOn` target needs the local vision model; without it this run rejects the test before testing. */
function describedTargetIssue({ test, config }: { test: HandTestFile; config: RunConfig }): string | null {
  if (config.visionUrl !== undefined && config.visionUrl !== null) {
    return null;
  }
  const described = test.steps.find((step): step is Extract<HandStep, { clickOn: string }> => "clickOn" in step);
  if (described === undefined) {
    return null;
  }
  const reason = config.visionUnavailableReason ?? "no vision server";
  return `${test.name}: clickOn "${described.clickOn}" needs the local vision model, which this run does not have (${reason}); use a role, label, placeholder, text or testid target`;
}

type TargetAppOutcome = { ok: true; app: string | undefined } | { ok: false; code: string; message: string };

/** The non-default app key a test runs on (undefined: the default app), by the rule execution and login use; `logins` absent skips the check. */
function nonDefaultAppOf({ test, logins }: { test: HandTestFile; logins: LoginAvailability | undefined }): TargetAppOutcome {
  if (logins === undefined || logins.apps === null) {
    if (test.app !== undefined) {
      return { ok: false, code: "unknown-app", message: `${test.name}: app ${test.app} needs apps in .sentra/config.json` };
    }
    return test.as === undefined || logins === undefined ? { ok: true, app: undefined } : { ok: false, code: "unknown-login-role", message: `${test.name}: runs as ${test.as} but .sentra/config.json is missing or invalid` };
  }
  const target = resolveTargetApp({ apps: logins.apps, app: test.app, as: test.as });
  if (!target.ok) {
    return { ok: false, code: target.code, message: `${test.name}: ${target.reason}` };
  }
  return { ok: true, app: target.app.isDefault ? undefined : target.app.key };
}

/** The per-test rules: key family, first step an open, every open a discovered route, no clickOn without vision, a known `as`. */
function handTestShape({ test, routeMap, config, logins }: HandTestShapeParams): CompileOutcome<HandTestShape> {
  const agent = agentFor({ name: test.name });
  if (agent === null) {
    return failed({ code: "invalid-request", message: `${test.name}: hand tests are functional (FN-) or chaos (CH-); visual checks are not hand-written` });
  }
  const described = describedTargetIssue({ test, config });
  if (described !== null) {
    return failed({ code: "vision-unavailable", message: described });
  }
  const target = nonDefaultAppOf({ test, logins });
  if (!target.ok) {
    return failed({ code: target.code, message: target.message });
  }
  const first = test.steps[0];
  if (first === undefined || !("open" in first)) {
    return failed({ code: "invalid-request", message: `${test.name}: the first step must be an open step` });
  }
  const routeIds: string[] = [];
  for (const step of test.steps) {
    if (!("open" in step)) {
      continue;
    }
    const routeId = routeIdFor({ path: step.open, routeMap, app: target.app });
    if (routeId === null) {
      return failed({ code: "invalid-request", message: `${test.name}: open path ${step.open} is not a route in routes.json` });
    }
    if (!routeIds.includes(routeId)) {
      routeIds.push(routeId);
    }
  }
  return { ok: true, value: { agent, firstPath: pathnameOf({ path: first.open }), routeIds, app: target.app } };
}

export interface HandTestIssue {
  code: string;
  message: string;
}

/**
 * Every reason one hand test would not compile on this run, with the exact `plan compile` rules: the test shape, each
 * profile's execution, and the plan validator's per-execution checks. Empty means it compiles.
 */
export function handTestIssues({ test, routeMap, config, profiles, logins }: CompileHandTestParams): HandTestIssue[] {
  const shape = handTestShape({ test, routeMap, config, logins });
  if (!shape.ok) {
    return [{ code: shape.code, message: shape.message }];
  }
  const flow = flowNameFor({ path: shape.value.firstPath });
  return test.profiles.flatMap((profileId) => {
    const compiled = compileExecution({ test, profileId, flow, routeIds: shape.value.routeIds, agent: shape.value.agent, config, profiles, app: shape.value.app });
    if (!compiled.ok) {
      return [{ code: compiled.code, message: compiled.message }];
    }
    const keyIssues = isScenarioKey(compiled.value.executionKey)
      ? []
      : [`${compiled.value.executionKey}: execution key must be <FN|CH|VS>-<segment>[-...]; segments follow the qa-run-report key format`];
    return [...keyIssues, ...planExecutionIssues({ execution: compiled.value, config })].map((message) => ({ code: "invalid-plan", message }));
  });
}

/**
 * Expands hand tests into a plan: one logical scenario per test, one execution per listed profile (key = test name + profile
 * suffix), one flow per distinct first-open path. Whatever cannot be compiled honestly is rejected by name, never invented.
 */
function compileHandTests({ tests, routeMap, config, profiles, logins }: CompilePlanParams): PlanOutcome {
  const flows = new Map<string, PlanFlow>();
  const flowByPath = new Map<string, string>();
  const scenarios: ScenarioPlan["scenarios"] = [];
  const executions: PlanExecution[] = [];
  const seenNames = new Set<string>();
  for (const test of tests) {
    if (seenNames.has(test.name)) {
      return failed({ code: "invalid-request", message: `duplicate test name ${test.name}` });
    }
    seenNames.add(test.name);
    const shape = handTestShape({ test, routeMap, config, logins });
    if (!shape.ok) {
      return shape;
    }
    const { agent, firstPath, routeIds, app } = shape.value;
    const flowKey = `${app ?? ""}|${firstPath}`;
    let flowName = flowByPath.get(flowKey);
    if (flowName === undefined) {
      const base = app === undefined ? flowNameFor({ path: firstPath }) : `${app}-${flowNameFor({ path: firstPath })}`;
      flowName = base;
      for (let suffix = 2; flows.has(flowName); suffix += 1) {
        flowName = `${base}-${suffix}`;
      }
      flowByPath.set(flowKey, flowName);
    }
    const flow = flows.get(flowName) ?? { name: flowName, routeIds: [] };
    flows.set(flowName, { name: flowName, routeIds: [...new Set([...flow.routeIds, ...routeIds])] });
    scenarios.push({ id: test.name, agent, flow: flowName, title: test.name });
    for (const profileId of test.profiles) {
      const compiled = compileExecution({ test, profileId, flow: flowName, routeIds, agent, config, profiles, app });
      if (!compiled.ok) {
        return compiled;
      }
      executions.push(compiled.value);
    }
  }
  return { ok: true, plan: { runId: config.runId, flows: [...flows.values()], scope: config.scope, scenarios, executions } };
}

/** A discovered route that can be opened directly: the first concrete URL and its path. */
interface AutoCheckRoute {
  route: Route;
  url: string;
  pathname: string;
}

/** One route per discovered route with a concrete URL, in route-map order, capped. */
function autoCheckRoutesFor({ routeMap }: { routeMap: RouteMap }): AutoCheckRoute[] {
  const routes = routeMap.routes.flatMap((route) => {
    const url = route.concreteUrls[0];
    return url === undefined ? [] : [{ route, url, pathname: new URL(url).pathname }];
  });
  return routes.slice(0, AUTO_CHECK_ROUTE_CAP);
}

interface CompileAutoChecksParams {
  routeMap: RouteMap;
  config: RunConfig;
  profiles: ProfilesDocument;
}

/**
 * The fallback plan when there is nothing hand-written to run: one read-only open of each discovered route, as the
 * desktop and mobile customer types. A rejected or missing profile simply adds no execution.
 */
function compileAutoChecks({ routeMap, config, profiles }: CompileAutoChecksParams): PlanOutcome {
  const flows: PlanFlow[] = [];
  const scenarios: LogicalScenario[] = [];
  const executions: PlanExecution[] = [];
  const entries = AUTO_CHECK_PROFILE_IDS.flatMap((profileId) => {
    const entry = profiles.profiles.find((candidate) => candidate.profile.id === profileId);
    return entry === undefined || entry.assessment.status === "rejected" ? [] : [{ profileId, profile: entry.profile }];
  });
  autoCheckRoutesFor({ routeMap }).forEach(({ route, url, pathname }, index) => {
    const scenarioId = `FN-PAGE-${index + 1}`;
    const flowName = `page-${index + 1}`;
    flows.push({ name: flowName, routeIds: [route.id] });
    scenarios.push({ id: scenarioId, agent: "functional", flow: flowName, title: `Auto-check ${pathname}` });
    for (const { profileId, profile } of entries) {
      executions.push({
        executionKey: `${scenarioId}-${PROFILE_KEY_SUFFIX[profileId]}`,
        scenarioId,
        engine: profile.engine,
        profile,
        agent: "functional",
        flow: flowName,
        setup: [],
        actions: [{ kind: "open", path: url, instruction: `Open ${pathname}` }],
        checks: [],
        timings: { actionTimeoutMs: AUTO_CHECK_ACTION_TIMEOUT_MS, executionTimeoutMs: AUTO_CHECK_EXECUTION_TIMEOUT_MS },
        triggers: [],
        expectedResult: {},
        routeIds: [route.id],
        fixture: { required: false },
        support: { status: "supported" },
        autoCheck: { url },
      });
    }
  });
  return { ok: true, plan: { runId: config.runId, flows, scope: config.scope, scenarios, executions } };
}

/** The first `open` path of a test that maps to no route (mapped, declared or under a catch-all); null when all map. */
function unmappedOpenPath({ test, routeMap, logins }: { test: HandTestFile; routeMap: RouteMap; logins: LoginAvailability | undefined }): string | null {
  const target = nonDefaultAppOf({ test, logins });
  if (!target.ok) {
    return null;
  }
  for (const step of test.steps) {
    if ("open" in step && routeIdFor({ path: step.open, routeMap, app: target.app }) === null) {
      return step.open;
    }
  }
  return null;
}

/**
 * Hand tests -> `plan.json`. A test opening a path no route matches is dropped and reported in `droppedTests` with the
 * path; the rest compile exactly as written, including their errors. Only with no tests at all do discovered routes
 * become read-only auto-checks: a set whose every test was dropped fails, it is never replaced by auto-checks.
 */
export function compilePlan(params: CompilePlanParams): CompilePlanResult {
  if (params.tests.length === 0) {
    const auto = compileAutoChecks(params);
    return auto.ok ? { ...auto, droppedTests: [] } : auto;
  }
  const droppedTests: DroppedHandTest[] = [];
  const kept: HandTestFile[] = [];
  for (const test of params.tests) {
    const path = unmappedOpenPath({ test, routeMap: params.routeMap, logins: params.logins });
    if (path === null) {
      kept.push(test);
    } else {
      droppedTests.push({ name: test.name, reason: `open path ${path} is not a route in routes.json, the walkthrough brief or under a catch-all`, path });
    }
  }
  if (kept.length === 0) {
    return failed({
      code: "unmapped-route",
      message: `every hand test was dropped: ${droppedTests.map((dropped) => `${dropped.name} (${dropped.reason})`).join("; ")}`,
    });
  }
  const compiled = compileHandTests({ ...params, tests: kept });
  return compiled.ok ? { ...compiled, droppedTests } : compiled;
}
