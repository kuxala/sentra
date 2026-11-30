import { RouteMapSchema, ScenarioPlanSchema } from "@sentra/contracts";
import type { PlanExecution, PlanValidationResult, ProfilesDocument, RouteMap, RunConfig, RunScope, ScenarioPlan } from "@sentra/contracts";

export interface ValidateScenarioPlanParams {
  input: unknown;
  routeMap: RouteMap;
  config?: RunConfig;
  profiles?: ProfilesDocument;
}
export interface SelectFlowNamesParams { names: string[]; scope: RunScope }
export type FlowSelection = { valid: true; names: string[] } | { valid: false; issues: string[]; availableFlowNames: string[] };

/** Scope errors never broaden the selection. Preserve the author's canonical flow spelling. */
export function selectFlowNames({ names, scope }: SelectFlowNamesParams): FlowSelection {
  const groups = new Map<string, string[]>();
  for (const name of names) groups.set(name.toLowerCase(), [...(groups.get(name.toLowerCase()) ?? []), name]);
  const issues = [...groups.values()].filter((group) => group.length > 1).map((group) => `Ambiguous flow names: ${group.join(", ")}`);
  const selected = scope.kind !== "named" ? names : scope.flowNames.flatMap((name) => {
    const matches = groups.get(name.toLowerCase()) ?? [];
    if (matches.length === 0) issues.push(`Unknown flow: ${name}`);
    return matches.length === 1 ? matches : [];
  });
  return issues.length > 0 ? { valid: false, issues, availableFlowNames: names } : { valid: true, names: [...new Set(selected)] };
}

function draftFlowNames(input: unknown): string[] {
  if (typeof input !== "object" || input === null || !("flows" in input) || !Array.isArray(input.flows)) return [];
  return input.flows.flatMap((flow: unknown) => typeof flow === "object" && flow !== null && "name" in flow && typeof flow.name === "string" ? [flow.name] : []);
}

function equalValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((value: unknown, index) => equalValue(value, right[index]));
  if (Array.isArray(left) || Array.isArray(right)) return false;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) return false;
  const leftValues = Object.entries(left).sort(([a], [b]) => a.localeCompare(b));
  const rightValues = Object.entries(right).sort(([a], [b]) => a.localeCompare(b));
  return leftValues.length === rightValues.length && leftValues.every(([key, value], index) => key === rightValues[index]?.[0] && equalValue(value, rightValues[index]?.[1]));
}

export interface ExecutionValidationParams { execution: PlanExecution; config?: RunConfig }
/** Per-execution plan rules; `validateScenarioPlan` and the walkthrough validator share them. */
export function planExecutionIssues({ execution, config }: ExecutionValidationParams): string[] {
  const issues: string[] = [];
  const prefix = execution.executionKey;
  const profile = execution.profile;
  if (profile.support.status === "unsupported" && execution.support.status === "supported") issues.push(`${prefix}: unsupported profile must remain Blocked/untested`);
  const adverse = profile.network.mode !== "normal" || profile.apiRules.length > 0 || profile.user.kind !== "normal";
  if (adverse && execution.support.status === "supported" && execution.expectedResult.recovery === undefined) issues.push(`${prefix}: adverse execution requires expected recovery behavior`);
  const requiredTriggers = [
    ...(profile.network.mode === "scheduled-offline" ? [profile.network.trigger] : []),
    ...profile.apiRules.map((rule) => rule.trigger),
    ...(profile.user.kind !== "normal" ? [profile.user.trigger] : []),
  ];
  for (const trigger of requiredTriggers) {
    if (!execution.triggers.some((planned) => equalValue(planned, trigger))) issues.push(`${prefix}: profile trigger missing from execution.triggers`);
  }
  const totalSteps = execution.setup.length + execution.actions.length + execution.checks.length;
  for (const trigger of execution.triggers) {
    if (trigger.kind === "after-step" && trigger.stepIndex >= totalSteps) issues.push(`${prefix}: after-step index ${trigger.stepIndex} is outside the continuous setup/actions/checks step sequence`);
  }
  if (profile.id === "service-failure" && !execution.fixture.required) issues.push(`${prefix}: service-failure requires a controlled fixture`);
  if (config !== undefined) {
    if (!config.engines.includes(execution.engine)) issues.push(`${prefix}: engine is not selected in run config`);
    if (!config.agents.includes(execution.agent)) issues.push(`${prefix}: agent is not selected in run config`);
    if (!config.profiles.some((frozen) => frozen.id === profile.id && frozen.revision === profile.revision && frozen.resolvedHash === profile.resolvedHash)) issues.push(`${prefix}: profile differs from the frozen run configuration`);
    const fixture = config.fixture;
    if (execution.fixture.required && execution.support.status !== "blocked" && (!fixture.declared || fixture.fixtureId !== execution.fixture.fixtureId || fixture.stateSeed !== execution.fixture.stateSeed)) issues.push(`${prefix}: missing/mismatched disposable fixture must remain Blocked`);
  }
  return issues;
}

/** Validate artifacts and cross-file references without authoring, multiplying or dropping executions. */
export function validateScenarioPlan({ input, routeMap, config, profiles }: ValidateScenarioPlanParams): PlanValidationResult {
  const parsed = ScenarioPlanSchema.safeParse(input);
  const availableFlowNames = draftFlowNames(input);
  if (!parsed.success) return { valid: false, issues: parsed.error.issues.map((issue) => `${issue.path.map(String).join(".") || "plan"}: ${issue.message}`), availableFlowNames };
  const plan = parsed.data;
  const routes = RouteMapSchema.parse(routeMap);
  const issues: string[] = [];
  if (plan.runId !== routes.runId || (config !== undefined && plan.runId !== config.runId)) issues.push("Plan, route map and run config must identify the same run");
  const selected = selectFlowNames({ names: plan.flows.map((flow) => flow.name), scope: plan.scope });
  if (!selected.valid) issues.push(...selected.issues);
  if (config !== undefined) {
    const configured = selectFlowNames({ names: availableFlowNames, scope: config.scope });
    if (!configured.valid) issues.push(...configured.issues);
    else if (selected.valid && !equalValue([...selected.names].sort(), [...configured.names].sort())) issues.push("Plan scope differs from the configured run scope");
  }
  if (profiles !== undefined && profiles.runId !== plan.runId) issues.push("Frozen profiles identify a different run");
  const routeIds = new Set(routes.routes.map((route) => route.id));
  for (const flow of plan.flows) for (const id of flow.routeIds) if (!routeIds.has(id)) issues.push(`Flow ${flow.name}: unknown route ${id}`);
  for (const execution of plan.executions) {
    const flow = plan.flows.find((entry) => entry.name.toLowerCase() === execution.flow.toLowerCase());
    for (const id of execution.routeIds) {
      if (!routeIds.has(id)) issues.push(`${execution.executionKey}: unknown route ${id}`);
      if (flow !== undefined && !flow.routeIds.includes(id)) issues.push(`${execution.executionKey}: route ${id} is outside flow ${flow.name}`);
    }
    if (profiles !== undefined) {
      const frozen = profiles.profiles.find((entry) => equalValue(entry.profile, execution.profile));
      if (frozen === undefined) issues.push(`${execution.executionKey}: profile differs from profiles.json`);
      else if (frozen.assessment.status === "rejected" && execution.support.status === "supported") issues.push(`${execution.executionKey}: rejected profile must remain Blocked/untested`);
    }
    issues.push(...planExecutionIssues({ execution, config }));
  }
  return issues.length > 0 ? { valid: false, issues, availableFlowNames } : { valid: true, plan };
}

function cell(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\|/g, "&#124;").replace(/[\r\n]/g, " ");
}

/** Explicit selected executions only; baseline stage first, with blocked selections still visible. */
export function orderedPlanExecutions(plan: ScenarioPlan): PlanExecution[] {
  const order = ["desktop-baseline", "mobile-layout", "slow-connection", "service-failure", "impatient-user"];
  const rank = (execution: PlanExecution): number => {
    const index = order.indexOf(execution.profile.id);
    return index < 0 ? order.length : index;
  };
  return [...plan.executions].sort((left, right) => rank(left) - rank(right));
}

export interface RenderScenarioPlanParams { plan: ScenarioPlan; routeMap: RouteMap }
export function renderScenarioPlan({ plan, routeMap }: RenderScenarioPlanParams): string {
  const parsed = ScenarioPlanSchema.parse(plan);
  const selection = selectFlowNames({ names: parsed.flows.map((flow) => flow.name), scope: parsed.scope });
  if (!selection.valid) throw new Error(selection.issues.join("; "));
  const selected = new Set(selection.names);
  const executionScenarioIds = new Set(parsed.executions.map((execution) => execution.scenarioId));
  const logical = parsed.scenarios.filter((scenario) => executionScenarioIds.has(scenario.id));
  const mapped = RouteMapSchema.parse(routeMap);
  if (mapped.runId !== parsed.runId) throw new Error("Route map does not match plan run");
  const plannedRoutes = new Set(parsed.executions.flatMap((execution) => execution.routeIds));
  const lines = [
    `# Scenario plan: ${cell(parsed.runId)}`, "", `Scope: ${selection.names.map(cell).join(", ")}.`, "",
    `${parsed.executions.length} initial executions; ${logical.filter((scenario) => scenario.agent !== "visual").length} Functional/Chaos logical scenarios; ${logical.filter((scenario) => scenario.agent === "visual").length} Visual logical scenarios (outside the 10–25 target).`, "",
    "Desktop/mobile web under simulated conditions. Explicit combinations only. Desktop baseline runs first at one browser slot; later profiles use measured admission. This plan records planned coverage, not successful visits.", "",
    `Planned route coverage: ${plannedRoutes.size}/${mapped.routes.length} discovered routes. All discovered routes remain in the denominator. Excluded scope: ${parsed.flows.filter((flow) => !selected.has(flow.name)).map((flow) => cell(flow.name)).join(", ") || "none"}.`, "",
    "Discovery gaps:", "",
    ...mapped.unsupportedRouterDetails.map((gap) => `- ${cell(gap)}`),
    `- Crawl: ${mapped.discoveryLimits.pagesVisited}/${mapped.discoveryLimits.maxPages} pages, depth cap ${mapped.discoveryLimits.maxDepth}; truncated: ${mapped.discoveryLimits.truncated}.`, "",
    "| Flow | Planned route IDs |", "| --- | --- |",
    ...parsed.flows.filter((flow) => selected.has(flow.name)).map((flow) => `| ${cell(flow.name)} | ${flow.routeIds.map(cell).join(", ")} |`), "",
    "| Execution | Scenario | Engine | Profile revision / hash | Support | Routes |", "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const execution of orderedPlanExecutions(parsed)) {
    const support = execution.support.status === "supported" ? "supported" : `${execution.support.status}: ${execution.support.reason}`;
    lines.push(`| ${cell(execution.executionKey)} | ${cell(execution.scenarioId)} | ${cell(execution.engine)} | ${cell(execution.profile.id)} r${execution.profile.revision} / ${cell(execution.profile.resolvedHash)} | ${cell(support)} | ${execution.routeIds.map(cell).join(", ")} |`);
  }
  lines.push("", "Omitted combinations (author-declared; no implied matrix):", "",
    ...(parsed.omittedCombinations?.map((omitted) => `- ${cell(omitted.logicalScenarioId)} / ${cell(omitted.engine)} / ${cell(omitted.profileId)}: ${cell(omitted.reason)}`) ?? ["- No omissions declared; unlisted combinations have no coverage claim."]));
  for (const execution of orderedPlanExecutions(parsed)) {
    lines.push("", `## ${cell(execution.executionKey)}`, "", `Scenario: ${cell(parsed.scenarios.find((scenario) => scenario.id === execution.scenarioId)?.title ?? execution.scenarioId)}. Flow: ${cell(execution.flow)}. Fixture: ${execution.fixture.required ? `${cell(execution.fixture.fixtureId)} / seed ${cell(execution.fixture.stateSeed)}` : "not required"}.`, "");
    for (const [label, value] of Object.entries({ Setup: execution.setup, Actions: execution.actions, Checks: execution.checks, Triggers: execution.triggers, "Expected result": execution.expectedResult, Timings: execution.timings, "Frozen profile": execution.profile })) {
      // Escape backticks so untrusted plan strings cannot break out of the JSON block.
      lines.push(`### ${label}`, "", "```json", JSON.stringify(value, null, 2).replace(/`/g, "\\u0060"), "```", "");
    }
  }
  return `${lines.join("\n")}\n`;
}
