#!/usr/bin/env node
// Deterministic plan helpers for /sentra. Node built-ins only, no model, no network.
//   node plan-helpers.mjs tests <dir> <out.json>   -> writes {"tests":[...]} from every <dir>/*.json (one hand test or an array each), for `plan compile --json @<out.json>`
//   node plan-helpers.mjs add-visual <run folder>  -> appends VS- layout executions (desktop-baseline, plus mobile-layout unless a diff scope touches no mobile file) for concrete routes (max 12, max 2 sibling pages per first path segment) to plan.json
// `plan validate` stays the gate: run it after add-visual.
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VISUAL_ROUTE_CAP = 12;
/** Sibling pages (`/product/a`, `/product/b`) share a template: lay out at most this many per first path segment. */
const VISUAL_PER_SEGMENT_CAP = 2;
const VISUAL_PROFILES = [
  { id: "desktop-baseline", suffix: "DB" },
  { id: "mobile-layout", suffix: "ML" },
];

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJsonAtomic(path, value) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}

function collectTests(dir, out) {
  const tests = readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .flatMap((file) => {
      const value = readJson(join(dir, file));
      return Array.isArray(value) ? value : [value];
    });
  writeJsonAtomic(out, { tests });
  console.log(JSON.stringify({ ok: true, tests: tests.length, names: tests.map((test) => test.name), out }));
}

function addVisual(runFolder) {
  const planPath = join(runFolder, "plan.json");
  const plan = readJson(planPath);
  const routes = readJson(join(runFolder, "routes.json")).routes;
  const profiles = readJson(join(runFolder, "profiles.json")).profiles;
  const runConfig = readJson(join(runFolder, "run.json")).config;
  const scope = runConfig.scope;
  const runOrigin = new URL(runConfig.appUrl).origin;

  const diffPath = join(runFolder, "diff.json");
  const diff = scope.kind === "diff" && existsSync(diffPath) ? readJson(diffPath) : null;
  const visualProfiles = diff !== null && diff.touchesMobile !== true ? VISUAL_PROFILES.filter(({ id }) => id !== "mobile-layout") : VISUAL_PROFILES;
  const accepted = visualProfiles.flatMap(({ id, suffix }) => {
    const entry = profiles.find((candidate) => candidate.profile.id === id);
    return entry === undefined || entry.assessment.status === "rejected" ? [] : [{ profile: entry.profile, suffix }];
  });
  const scenarios = plan.scenarios.filter((scenario) => scenario.agent !== "visual");
  const executions = plan.executions.filter((execution) => execution.agent !== "visual");
  const flows = [...plan.flows];
  const flowNames = new Set(flows.map((flow) => flow.name.toLowerCase()));
  const added = [];
  const seenPaths = new Set();
  const perSegment = new Map();

  for (const route of routes) {
    if (added.length >= VISUAL_ROUTE_CAP) break;
    const url = route.concreteUrls[0];
    if (url === undefined) continue;
    const parsed = new URL(url);
    if (parsed.origin !== runOrigin) continue;
    const path = `${parsed.pathname}${parsed.search}`;
    if (seenPaths.has(path)) continue;
    const segment = parsed.pathname.split("/").filter((part) => part !== "").length > 1 ? parsed.pathname.split("/")[1] : parsed.pathname;
    if ((perSegment.get(segment) ?? 0) >= VISUAL_PER_SEGMENT_CAP) continue;
    let flow = flows.find((candidate) => candidate.routeIds.includes(route.id))?.name;
    if (flow === undefined) {
      if (scope.kind !== "all") continue;
      let name = `visual-p${added.length + 1}`;
      for (let suffix = 2; flowNames.has(name.toLowerCase()); suffix += 1) name = `visual-p${added.length + 1}-${suffix}`;
      flows.push({ name, routeIds: [route.id] });
      flowNames.add(name.toLowerCase());
      flow = name;
    }
    seenPaths.add(path);
    perSegment.set(segment, (perSegment.get(segment) ?? 0) + 1);
    const scenarioId = `VS-P${added.length + 1}`;
    scenarios.push({ id: scenarioId, agent: "visual", flow, title: `Layout ${path}` });
    for (const { profile, suffix } of accepted) {
      executions.push({
        executionKey: `${scenarioId}-${suffix}`,
        scenarioId,
        engine: profile.engine,
        profile,
        agent: "visual",
        flow,
        setup: [],
        actions: [{ kind: "open", path, instruction: `Open ${path}` }],
        checks: [],
        timings: { actionTimeoutMs: 10000, executionTimeoutMs: 60000 },
        triggers: [],
        expectedResult: {},
        routeIds: [route.id],
        fixture: { required: false },
        support: { status: "supported" },
      });
    }
    added.push(`${scenarioId} ${path}`);
  }
  writeJsonAtomic(planPath, { ...plan, flows, scenarios, executions });
  console.log(JSON.stringify({ ok: true, visualScenarios: added, profiles: accepted.map((entry) => entry.profile.id) }));
}

const [command, first, second] = process.argv.slice(2);
if (command === "tests" && first !== undefined && second !== undefined) {
  collectTests(first, second);
} else if (command === "add-visual" && first !== undefined) {
  addVisual(first);
} else {
  console.error("usage: plan-helpers.mjs tests <dir> <out.json> | add-visual <run folder>");
  process.exit(2);
}
