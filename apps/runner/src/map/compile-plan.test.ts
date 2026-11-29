import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RunConfigSchema, ScenarioPlanSchema } from "@sentra/contracts";
import type { HandTestFile, ProfilesDocument, RouteMap, RunConfig, ScenarioAction } from "@sentra/contracts";
import { getBuiltInProfile, listBuiltInProfiles } from "../browser/profiles";
import { compilePlan } from "./compile-plan";

const RUN_ID = "run-1";
const APP_URL = "http://127.0.0.1:5173";
const PUBLIC_APP_URL = "https://example.com";

function profilesDocument(): ProfilesDocument {
  return {
    runId: RUN_ID,
    resolvedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
    engines: ["chromium"],
    fixture: { declared: false },
    profiles: listBuiltInProfiles().map((profile) => ({ profile, assessment: { status: "accepted" } })),
  };
}

function runConfig(overrides: RunConfigOverrides = {}): RunConfig {
  const desktop = getBuiltInProfile("desktop-baseline");
  assert.ok(desktop !== undefined);
  return RunConfigSchema.parse({
    runId: RUN_ID,
    name: "demo",
    appUrl: APP_URL,
    repoPath: "/repo",
    startCommand: "npm run dev",
    portBinding: { kind: "env", variable: "PORT", startupCheckPassed: true },
    engines: ["chromium"],
    profiles: [{ id: desktop.id, revision: desktop.revision, resolvedHash: desktop.resolvedHash }],
    requestedBrowserSlots: 1,
    capacityArtifact: { path: ".sentra/runs/run-1/capacity.json" },
    fixture: { declared: false },
    browserLocalState: { supported: true },
    scope: { kind: "all" },
    mode: "report-only",
    agents: ["functional"],
    commitSha: "abc123",
    gitStatus: "",
    sourceFingerprint: { hash: "h", includesTracked: true, includesUntracked: true, exclusions: [".git", ".sentra"] },
    startedAt: "2026-01-01T00:00:00.000Z",
    executionDeadlineAt: "2026-01-01T00:30:00.000Z",
    limits: {
      executionBudgetMs: 1_800_000,
      cleanupGraceMs: 120_000,
      actionTimeoutMs: 10_000,
      startupTimeoutMs: 60_000,
      reproTimeoutMs: 60_000,
      fixAgentTimeoutMs: 300_000,
      maxModelTestingRoles: 3,
      maxFixAuthors: 2,
    },
    ...overrides,
  });
}

interface RunConfigOverrides {
  targetMode?: RunConfig["targetMode"];
  appUrl?: string;
  startCommand?: string;
  portBinding?: RunConfig["portBinding"];
  mode?: RunConfig["mode"];
  requestedBrowserSlots?: number;
}

/** A live-site run: report-only, no start command, external binding, at most two slots. */
function publicRunConfig(): RunConfig {
  return runConfig({
    targetMode: "public",
    appUrl: PUBLIC_APP_URL,
    startCommand: "",
    portBinding: { kind: "external" },
    requestedBrowserSlots: 2,
  });
}

function routeMap(): RouteMap {
  return {
    runId: RUN_ID,
    routes: [
      {
        id: "route-home",
        pathPattern: "/",
        concreteUrls: [`${APP_URL}/`],
        sources: ["repo"],
        sourceFiles: ["src/App.tsx"],
        dependencyFiles: [],
        mapping: { status: "complete" },
      },
    ],
    discoveryLimits: { maxPages: 50, maxDepth: 3, pagesVisited: 1, truncated: false },
    unsupportedRouterDetails: [],
  };
}

function handTest({ steps, profiles = ["desktop-baseline"] }: { steps: HandTestFile["steps"]; profiles?: HandTestFile["profiles"] }): HandTestFile {
  return { name: "FN-CART", profiles, steps };
}

/** Actions of the single planned execution, minus the open step. */
function compiledActions({ steps }: { steps: HandTestFile["steps"] }): ScenarioAction[] {
  const compiled = compilePlan({ tests: [handTest({ steps })], routeMap: routeMap(), config: runConfig(), profiles: profilesDocument() });
  assert.ok(compiled.ok, compiled.ok ? "" : compiled.message);
  assert.ok(ScenarioPlanSchema.safeParse(compiled.plan).success);
  const execution = compiled.plan.executions[0];
  assert.ok(execution !== undefined);
  return execution.actions;
}

describe("plain-English clickOn compilation", () => {
  it("compiles clickOn into a described click with its expectation", () => {
    const actions = compiledActions({ steps: [{ open: "/" }, { clickOn: "Place order", expect: "Order placed" }] });
    assert.deepEqual(actions[1], {
      kind: "click",
      target: { by: "described", value: "Place order" },
      instruction: "Click on Place order",
      expectation: { kind: "text-visible", text: "Order placed" },
    });
  });

  it("compiles clickOn without an expectation to a click with no expectation", () => {
    const actions = compiledActions({ steps: [{ open: "/" }, { clickOn: "Place order" }] });
    assert.deepEqual(actions[1], { kind: "click", target: { by: "described", value: "Place order" }, instruction: "Click on Place order" });
  });
});

describe("existing hand steps are unchanged", () => {
  it("keeps testid, text, type, press and expect steps as they were", () => {
    const actions = compiledActions({
      steps: [
        { open: "/" },
        { click: "add-to-cart", expect: "Added" },
        { clickText: "Checkout" },
        { type: "email", text: "a@b.c" },
        { press: "Enter", expect: "Thanks" },
        { expect: "Order placed" },
      ],
    });
    assert.deepEqual(actions, [
      { kind: "open", path: "/", instruction: "Open /" },
      { kind: "click", target: { by: "selector", value: '[data-testid="add-to-cart"]' }, instruction: "Click add-to-cart", expectation: { kind: "text-visible", text: "Added" } },
      { kind: "click", target: { by: "text", value: "Checkout" }, instruction: 'Click text "Checkout"' },
      { kind: "type", target: { by: "selector", value: '[data-testid="email"]' }, text: "a@b.c", instruction: "Type into email" },
      { kind: "press", key: "Enter", instruction: "Press Enter", expectation: { kind: "text-visible", text: "Thanks" } },
      { kind: "check", instruction: "Text visible: Order placed", expectation: { kind: "text-visible", text: "Order placed" } },
    ]);
  });
});

describe("API-fault profiles and the target", () => {
  const steps: HandTestFile["steps"] = [{ open: "/" }, { clickOn: "Place order", expect: "Order placed" }];

  it("rejects an API-rule profile on a local run that declares no fixture", () => {
    const compiled = compilePlan({
      tests: [handTest({ steps, profiles: ["service-failure"] })],
      routeMap: routeMap(),
      config: runConfig(),
      profiles: profilesDocument(),
    });
    assert.ok(!compiled.ok);
    assert.equal(compiled.code, "profile-not-compilable");
    assert.match(compiled.message, /declares none/);
  });

  it("compiles an API-rule profile on a public target without a fixture", () => {
    const compiled = compilePlan({
      tests: [handTest({ steps, profiles: ["service-failure"] })],
      routeMap: routeMap(),
      config: publicRunConfig(),
      profiles: profilesDocument(),
    });
    assert.ok(compiled.ok, compiled.ok ? "" : compiled.message);
    const execution = compiled.plan.executions[0];
    assert.ok(execution !== undefined);
    assert.deepEqual(execution.fixture, { required: false });
  });

  it("still rejects an API-rule profile on a public target when the user profile needs an unexpressible action", () => {
    const compiled = compilePlan({
      tests: [handTest({ steps, profiles: ["impatient-user"] })],
      routeMap: routeMap(),
      config: publicRunConfig(),
      profiles: profilesDocument(),
    });
    assert.ok(!compiled.ok);
    assert.equal(compiled.code, "profile-not-compilable");
  });
});
