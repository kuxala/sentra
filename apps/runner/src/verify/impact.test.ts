import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ScenarioPlanSchema } from "@sentra/contracts";
import type { RouteMap, ScenarioPlan } from "@sentra/contracts";
import { listBuiltInProfiles } from "../browser/profiles";
import { selectImpactedScenarios } from "./impact";

const APP = "http://localhost:4000";
function plan(): ScenarioPlan {
  const profile = listBuiltInProfiles().find((entry) => entry.id === "desktop-baseline");
  if (profile === undefined) throw new Error("Missing built-in profile");
  return ScenarioPlanSchema.parse({ runId: "run", scope: { kind: "all" }, flows: [{ name: "Cart", routeIds: ["cart"] }, { name: "Catalog", routeIds: ["catalog"] }],
    scenarios: [{ id: "FN-CART", agent: "functional", flow: "Cart", title: "Cart" }, { id: "VS-CATP", agent: "visual", flow: "Catalog", title: "Catalog" }],
    executions: [{ executionKey: "FN-CART-DB", scenarioId: "FN-CART", agent: "functional", flow: "Cart", routeIds: ["cart"] }, { executionKey: "VS-CATP-DB", scenarioId: "VS-CATP", agent: "visual", flow: "Catalog", routeIds: ["catalog"] }].map((entry) => ({ ...entry, engine: "chromium", profile, setup: [], actions: [{ kind: "open", path: entry.routeIds[0] === "cart" ? "/cart" : "/catalog", instruction: "Open route" }], checks: [], triggers: [], expectedResult: {}, timings: { actionTimeoutMs: 1000, executionTimeoutMs: 10000 }, fixture: { required: false }, support: { status: "supported" } })),
  });
}
function routes(): RouteMap {
  return { runId: "run", discoveryLimits: { maxPages: 50, maxDepth: 3, pagesVisited: 2, truncated: false }, unsupportedRouterDetails: [], routes: [
    { id: "cart", pathPattern: "/cart", concreteUrls: [`${APP}/cart`], sources: ["repo"], sourceFiles: ["src/Cart.tsx"], dependencyFiles: ["src/cart/price.ts", "src/cart/tax.ts", "src/shared.css"], mapping: { status: "complete" } },
    { id: "catalog", pathPattern: "/catalog", concreteUrls: [`${APP}/catalog`], sources: ["repo"], sourceFiles: ["src/Catalog.tsx"], dependencyFiles: ["src/shared.css"], mapping: { status: "complete" } },
  ] };
}

describe("impact selection", () => {
  for (const file of ["src/Cart.tsx", "src/cart/price.ts", "src/cart/tax.ts"]) it(`selects a direct/transitive dependency: ${file}`, () => {
    const result = selectImpactedScenarios({ plan: plan(), routeMap: routes(), canonicalBaseUrl: APP, ownExecutionKeys: ["FN-CART-DB"], changedFiles: [file] });
    assert.deepEqual(result.requiredExecutionKeys, ["FN-CART-DB"]);
    assert.equal(result.fallbackReason, null);
    assert.equal(result.impactedScenarios[0]?.ownScenario, true);
  });
  it("keeps the bug's own execution when another route is impacted", () => {
    const result = selectImpactedScenarios({ plan: plan(), routeMap: routes(), canonicalBaseUrl: APP, ownExecutionKeys: ["FN-CART-DB"], changedFiles: ["src/Catalog.tsx"] });
    assert.deepEqual(result.requiredExecutionKeys, ["FN-CART-DB", "VS-CATP-DB"]);
    assert.equal(result.fallbackReason, null);
  });
  it("falls back for shared CSS, unknown/new files and empty changed files", () => {
    for (const changedFiles of [["src/shared.css"], ["src/new.ts"], []]) {
      const result = selectImpactedScenarios({ plan: plan(), routeMap: routes(), canonicalBaseUrl: APP, ownExecutionKeys: ["FN-CART-DB"], changedFiles });
      assert.deepEqual(result.requiredExecutionKeys, ["FN-CART-DB", "VS-CATP-DB"]);
      assert.ok(result.fallbackReason);
      assert.ok(result.impactedScenarios.every((entry) => entry.selectionReason.includes(result.fallbackReason ?? "missing reason")));
    }
  });
  it("falls back for unresolved mapping and empty mapped execution selection", () => {
    const map = routes();
    const first = map.routes[0];
    if (first === undefined) throw new Error("Missing route");
    first.mapping = { status: "unknown", reason: "unresolved import" };
    assert.match(selectImpactedScenarios({ plan: plan(), routeMap: map, canonicalBaseUrl: APP, ownExecutionKeys: ["FN-CART-DB"], changedFiles: ["src/Cart.tsx"] }).fallbackReason ?? "", /Incomplete/);
    const scoped = plan();
    scoped.executions = scoped.executions.filter((entry) => entry.executionKey === "FN-CART-DB");
    assert.match(selectImpactedScenarios({ plan: scoped, routeMap: routes(), canonicalBaseUrl: APP, ownExecutionKeys: ["FN-CART-DB"], changedFiles: ["src/Catalog.tsx"] }).fallbackReason ?? "", /Empty mapped/);
  });
  it("maps canonical open URLs even when routeIds are omitted", () => {
    const input = plan();
    const first = input.executions[0];
    if (first === undefined) throw new Error("Missing execution");
    first.routeIds = [];
    first.actions = [{ kind: "open", path: `${APP}/cart?tab=total#summary`, instruction: "Open cart" }];
    const result = selectImpactedScenarios({ plan: input, routeMap: routes(), canonicalBaseUrl: APP, ownExecutionKeys: ["FN-CART-DB"], changedFiles: ["src/Cart.tsx"] });
    assert.equal(result.fallbackReason, null);
  });
  it("fallback preserves scope and blocked/untested selections", () => {
    const input = plan();
    input.scope = { kind: "named", flowNames: ["cArT"] };
    input.executions = input.executions.filter((entry) => entry.flow === "Cart");
    const first = input.executions[0];
    if (first === undefined) throw new Error("Missing execution");
    first.support = { status: "blocked", reason: "fixture unavailable" };
    const result = selectImpactedScenarios({ plan: input, routeMap: routes(), canonicalBaseUrl: APP, ownExecutionKeys: ["FN-CART-DB"], changedFiles: ["unknown"] });
    assert.deepEqual(result.requiredExecutionKeys, ["FN-CART-DB"]);
    assert.equal(result.impactedScenarios[0]?.baselineStatus, null);
  });
  it("rejects own executions outside scope and invalid paths instead of dropping them", () => {
    assert.throws(() => selectImpactedScenarios({ plan: plan(), routeMap: routes(), canonicalBaseUrl: APP, ownExecutionKeys: ["FN-MISS-DB"], changedFiles: ["src/Cart.tsx"] }));
    assert.throws(() => selectImpactedScenarios({ plan: plan(), routeMap: routes(), canonicalBaseUrl: APP, ownExecutionKeys: ["FN-CART-DB"], changedFiles: ["../secret"] }));
  });
});
