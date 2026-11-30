import { createHash } from "node:crypto";
import { ImpactedScenarioSchema, RouteMapSchema, ScenarioPlanSchema } from "@sentra/contracts";
import type { ImpactedScenario, Route, RouteMap, ScenarioPlan, StepLogEntry } from "@sentra/contracts";
import { selectFlowNames } from "../map/scenario-plan";

export interface SelectImpactParams {
  plan: ScenarioPlan;
  routeMap: RouteMap;
  changedFiles: string[];
  ownExecutionKeys: string[];
  canonicalBaseUrl: string;
  /** Keys triage retired as authoring errors: never replayed, never must-match. Own keys are never dropped. */
  retiredExecutionKeys?: string[];
}
export interface ImpactSelection {
  requiredExecutionKeys: string[];
  fallbackReason: string | null;
  impactedScenarios: ImpactedScenario[];
}

function canonicalPath(url: string, base: URL): string | null {
  try {
    const parsed = new URL(url, base);
    return parsed.origin === base.origin && !parsed.username && !parsed.password ? parsed.pathname.replace(/\/+$/, "") || "/" : null;
  } catch { return null; }
}

/** Conservative, pure selection. Persist impactedScenarios before replay: keys/reasons are the inventory. */
export function selectImpactedScenarios({ plan: rawPlan, routeMap: rawMap, changedFiles, ownExecutionKeys, canonicalBaseUrl, retiredExecutionKeys = [] }: SelectImpactParams): ImpactSelection {
  const plan = ScenarioPlanSchema.parse(rawPlan);
  const routeMap = RouteMapSchema.parse(rawMap);
  if (plan.runId !== routeMap.runId) throw new Error("Impact inputs belong to different runs");
  const base = new URL(canonicalBaseUrl);
  if (!["http:", "https:"].includes(base.protocol)) throw new Error("Canonical app URL must use HTTP(S)");
  const selection = selectFlowNames({ names: plan.flows.map((flow) => flow.name), scope: plan.scope });
  if (!selection.valid) throw new Error(selection.issues.join("; "));
  const flows = new Set(selection.names.map((name) => name.toLowerCase()));
  const executions = plan.executions.filter((execution) => flows.has(execution.flow.toLowerCase()));
  const own = new Set(ownExecutionKeys);
  if (own.size === 0) throw new Error("Impact selection needs the bug's own execution keys");
  for (const key of own) if (!executions.some((execution) => execution.executionKey === key)) throw new Error(`Own execution ${key} is missing or outside frozen scope`);
  const reasons = new Set<string>();
  const files = [...new Set(changedFiles)];
  if (files.length === 0) reasons.add("Empty changed-file selection");
  for (const file of files) if (!file || file.startsWith("/") || file.includes("\\") || file.split("/").some((part) => part === ".." || part === ".")) throw new Error(`Changed path is not canonical repository-relative: ${file}`);
  if (routeMap.discoveryLimits.truncated || routeMap.unsupportedRouterDetails.length > 0) reasons.add("Route discovery has explicit gaps or was truncated");
  const routes = new Map(routeMap.routes.map((route) => [route.id, route]));
  const fileRoutes = new Map<string, Set<string>>();
  for (const route of routeMap.routes) {
    if (route.mapping.status !== "complete" || route.sourceFiles.length === 0) reasons.add(`Incomplete source mapping: ${route.id}`);
    for (const file of [...route.sourceFiles, ...route.dependencyFiles]) {
      const users = fileRoutes.get(file) ?? new Set<string>();
      users.add(route.id);
      fileRoutes.set(file, users);
    }
  }
  const impactedRoutes = new Set<string>();
  for (const file of files) {
    const users = fileRoutes.get(file);
    if (users === undefined || users.size === 0) reasons.add(`Unknown changed file: ${file}`);
    else {
      if (users.size > 1) reasons.add(`Changed shared file: ${file}`);
      for (const routeId of users) impactedRoutes.add(routeId);
    }
  }
  const routeIdsByExecution = new Map<string, Set<string>>();
  for (const execution of executions) {
    const memberships = new Set(execution.routeIds);
    for (const routeId of memberships) if (!routes.has(routeId)) reasons.add(`Unknown route reference: ${execution.executionKey}/${routeId}`);
    for (const action of [...execution.setup, ...execution.actions]) {
      if (action.kind !== "open") continue;
      const path = canonicalPath(action.path, base);
      const matches: Route[] = path === null ? [] : routeMap.routes.filter((route) => route.concreteUrls.some((url) => canonicalPath(url, base) === path));
      if (matches.length === 0) reasons.add(`Unmapped canonical route URL: ${execution.executionKey}/${action.path}`);
      for (const route of matches) memberships.add(route.id);
    }
    if (memberships.size === 0) reasons.add(`Missing execution route membership: ${execution.executionKey}`);
    routeIdsByExecution.set(execution.executionKey, memberships);
  }
  const directlyImpacted = executions.filter((execution) => [...(routeIdsByExecution.get(execution.executionKey) ?? [])].some((id) => impactedRoutes.has(id)));
  if (directlyImpacted.length === 0) reasons.add("Empty mapped impact selection");
  const fallbackReason = reasons.size > 0 ? [...reasons].sort().join("; ") : null;
  const retired = new Set(retiredExecutionKeys.filter((key) => !own.has(key)));
  const candidates = fallbackReason === null ? executions.filter((execution) => own.has(execution.executionKey) || directlyImpacted.includes(execution)) : executions;
  const selected = candidates.filter((execution) => !retired.has(execution.executionKey));
  const impactedScenarios = selected.map((execution) => ImpactedScenarioSchema.parse({
    executionKey: execution.executionKey,
    ownScenario: own.has(execution.executionKey),
    selectionReason: [own.has(execution.executionKey) ? "Bug's own execution" : "Impacted route source or transitive dependency", ...(fallbackReason === null ? [] : [`Full scoped fallback: ${fallbackReason}`])].join("; "),
    baselineStatus: null, patchedStatus: null, baselineDefectSignature: null, patchedDefectSignature: null,
  }));
  return { requiredExecutionKeys: impactedScenarios.map((scenario) => scenario.executionKey), fallbackReason, impactedScenarios };
}

export interface SelectScopedParams {
  plan: ScenarioPlan;
  ownExecutionKeys: string[];
  /** Retired, write-denied and known-bug keys: never replayed. Own keys are never dropped. */
  excludedExecutionKeys: string[];
  /** The run's initial dev test steps: where each execution ended and where the own failures were observed. */
  initialSteps: StepLogEntry[];
  seed: string;
  sampleCount: number;
  sameRouteCap: number;
  /** Paths of routes whose source or dependency files the patch changed: same-route keys touching them are kept first. */
  patchedRoutePaths: string[];
}

export interface ScopedSelection {
  impactedScenarios: ImpactedScenario[];
  totalKeys: number;
}

const OWN_REPLAYS_PER_SIDE = 2;

function pathOf(url: string | null): string | null {
  if (url === null) return null;
  try { return new URL(url).pathname.replace(/\/+$/, "") || "/"; } catch { return null; }
}

function firstAttempt({ steps, executionKey }: { steps: StepLogEntry[]; executionKey: string }): StepLogEntry[] {
  const own = steps.filter((entry) => entry.executionKey === executionKey);
  const attemptId = own[0]?.attemptId;
  return own.filter((entry) => entry.attemptId === attemptId);
}

function seededRank({ seed, value }: { seed: string; value: string }): string {
  return createHash("sha256").update(`${seed}\u0000${value}`).digest("hex");
}

/** Tiered inventory: own ×2, executions ending on a route where an own failure was seen ×1, then seeded samples of the other routes ×1. */
export interface PatchedRoutePathsParams {
  routeMap: RouteMap;
  changedFiles: string[];
  canonicalBaseUrl: string;
}

export function patchedRoutePaths({ routeMap: rawMap, changedFiles, canonicalBaseUrl }: PatchedRoutePathsParams): string[] {
  const routeMap = RouteMapSchema.parse(rawMap);
  const base = new URL(canonicalBaseUrl);
  const files = new Set(changedFiles);
  return [...new Set(routeMap.routes.filter((route) => [...route.sourceFiles, ...route.dependencyFiles].some((file) => files.has(file)))
    .flatMap((route) => route.concreteUrls.flatMap((url) => canonicalPath(url, base) ?? [])))];
}

export function selectScopedScenarios({ plan: rawPlan, ownExecutionKeys, excludedExecutionKeys, initialSteps, seed, sampleCount, sameRouteCap, patchedRoutePaths }: SelectScopedParams): ScopedSelection {
  const plan = ScenarioPlanSchema.parse(rawPlan);
  const selection = selectFlowNames({ names: plan.flows.map((flow) => flow.name), scope: plan.scope });
  if (!selection.valid) throw new Error(selection.issues.join("; "));
  const flows = new Set(selection.names.map((name) => name.toLowerCase()));
  const own = new Set(ownExecutionKeys);
  const excluded = new Set(excludedExecutionKeys.filter((key) => !own.has(key)));
  const universe = plan.executions.filter((execution) => flows.has(execution.flow.toLowerCase()) && !excluded.has(execution.executionKey));
  for (const key of own) if (!universe.some((execution) => execution.executionKey === key)) throw new Error(`Own execution ${key} is missing or outside frozen scope`);
  const failRoutes = new Set<string>();
  for (const key of own) {
    const failing = firstAttempt({ steps: initialSteps, executionKey: key }).find((entry) => entry.expectationMet === false || entry.errorText !== null);
    const path = pathOf(failing?.currentUrl ?? null);
    if (path !== null) failRoutes.add(path);
  }
  const endRoute = (key: string): string => pathOf(firstAttempt({ steps: initialSteps, executionKey: key }).at(-1)?.currentUrl ?? null) ?? "(unknown)";
  const others = universe.filter((execution) => !own.has(execution.executionKey));
  const patched = new Set(patchedRoutePaths);
  const touchesPatched = (key: string): boolean => firstAttempt({ steps: initialSteps, executionKey: key }).some((entry) => patched.has(pathOf(entry.currentUrl) ?? ""));
  const sameRoute = others.filter((execution) => failRoutes.has(endRoute(execution.executionKey)))
    .map((execution) => ({ execution, preferred: touchesPatched(execution.executionKey) ? 0 : 1, rank: seededRank({ seed, value: execution.executionKey }) }))
    .sort((left, right) => left.preferred - right.preferred || left.rank.localeCompare(right.rank))
    .slice(0, sameRouteCap)
    .map((entry) => entry.execution);
  const sameRouteFailures = others.filter((execution) => failRoutes.has(endRoute(execution.executionKey)));
  const byRoute = new Map<string, string[]>();
  for (const execution of others.filter((candidate) => !sameRouteFailures.includes(candidate))) {
    const route = endRoute(execution.executionKey);
    byRoute.set(route, [...(byRoute.get(route) ?? []), execution.executionKey]);
  }
  const queues = [...byRoute.entries()]
    .sort(([left], [right]) => seededRank({ seed, value: left }).localeCompare(seededRank({ seed, value: right })))
    .map(([route, keys]) => ({ route, keys: [...keys].sort((left, right) => seededRank({ seed, value: left }).localeCompare(seededRank({ seed, value: right }))) }));
  const samples: { key: string; route: string }[] = [];
  for (let round = 0; samples.length < sampleCount && queues.some((queue) => queue.keys.length > round); round += 1) {
    for (const queue of queues) {
      const key = queue.keys[round];
      if (key !== undefined && samples.length < sampleCount) samples.push({ key, route: queue.route });
    }
  }
  const scenario = ({ executionKey, ownScenario, selectionReason }: { executionKey: string; ownScenario: boolean; selectionReason: string }): ImpactedScenario => ImpactedScenarioSchema.parse({
    executionKey, ownScenario, selectionReason,
    baselineStatus: null, patchedStatus: null, baselineDefectSignature: null, patchedDefectSignature: null,
    ...(ownScenario ? { replaysPerSide: OWN_REPLAYS_PER_SIDE } : {}),
  });
  const impactedScenarios = [
    ...universe.filter((execution) => own.has(execution.executionKey)).map((execution) => scenario({ executionKey: execution.executionKey, ownScenario: true, selectionReason: "Bug's own execution (scoped: ×2, must flip FAIL→PASS)" })),
    ...sameRoute.map((execution) => scenario({ executionKey: execution.executionKey, ownScenario: false, selectionReason: `Same route as the failure (${endRoute(execution.executionKey)})` })),
    ...samples.map((sample) => scenario({ executionKey: sample.key, ownScenario: false, selectionReason: `Seeded sample of another route (${sample.route})` })),
  ];
  return { impactedScenarios, totalKeys: universe.length };
}
