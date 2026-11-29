# P6 requests and handoff

All P6 slices implemented in owned paths. No registry, contracts, browser/run infrastructure, manifests or the target app files changed. Only typechecking performed; no unit tests or live crawl run.

## Team A: serial registry integration

Live registry inspection confirmed Team A registered plan validate/render, map and scenario visited. Handler interfaces from `apps/runner/src/commands/map.ts`:

- `map` → `createMapHandler({ runs, sessions, executor })`; use the daemon's existing shared `StepExecutor`, not a new instance.
- `scenario visited` → `createScenarioVisitedHandler(runs)`.

These use the existing contract requests/responses. `map` requires an active admitted run and exactly one accepted frozen desktop-baseline profile with normal transport/actions and no API/CPU injection. It forces `fixture: { declared: false }` for mapping, so fixture mutation permission is never inherited. Overlapping map commands are refused.

## Implemented interfaces and behavior

- `discoverRepoRoutes({ repoPath, runId, appUrl }): Promise<RouteMap>` in `map/repo-routes.ts`: bounded literal React Router discovery, deterministic pattern IDs, shared router/manifest plus resolved transitive local imports. Static concrete URLs are candidates, not successful visits. Unknown source mapping forces full-scope impact fallback.
- `crawlApp({ run, sessions, executor, profile }): Promise<CrawlResult>` in `map/crawl.ts`: breadth-first, same-origin HTTP(S), at most 50 attempted document loads and depth 3. `/sitemap.xml` and XML sitemap indexes use the same queue, executor/evidence and caps. Sitemap edges consume depth. No forms/actions beyond instrumented `open`; anchor downloads and known download extensions are skipped.
- Every document load uses P4 `StepExecutor.execute`, which owns the screenshot helper and append-only step-log writer. Identity is keyless runner / purpose map / dev, with unique page attempt IDs. No raw `goto`, `fetch`, screenshots or custom step logging. DOM link/XML inspection is passive.
- Every context holds one P3 general scheduler lease; contexts close before leases release. Admission and time remaining are checked before work, action timeouts are bounded by remaining execution time, and the P3 abort signal closes the current session. Queue/depth/page/link caps, unvisited URLs, missing sitemap, failed loads and unresolved patterns persist in `unsupportedRouterDetails`; truncation stays explicit. Step-evidence write failures fail the command rather than yielding an apparently valid map.
- `mergeRouteMaps({ repository, crawl })` retains route IDs/patterns/sources/source files/dependencies/mapping confidence and associates successful crawled URLs with matching patterns. Static patterns rank before dynamic segments and catch-alls. Ambiguous equal-rank matches remain explicit gaps and do not credit multiple routes in actual coverage.
- `scenario visited` reads contract-validated artifacts/logs; counts only successful initial test navigation on dev, under a selected supported execution and its frozen engine/profile, with matching scenario identity. Map/triage/repro/verify, failed navigation, passive snapshot/check records, and later attempts are excluded. Changed-URL click/press records can establish a load. Routes deduplicate per logical scenario and globally; planned route IDs are independent. Denominator is every discovered route.
- `validateScenarioPlan({ input, routeMap, config?, profiles? })` checks contract shape, unique case-insensitive scope, cross-file references, frozen profiles, fixtures, triggers and recovery. The shared schema alone governs scenario/execution key format.
- `renderScenarioPlan({ plan, routeMap })` reports planned coverage and gaps, selected executions/distinct logical scenarios, blocked/untested reasons, setup/actions/checks/triggers/expectations, frozen settings, and author-declared `omittedCombinations` without inventing a matrix.

## Resolved by coordinator/integrator

- `after-step.stepIndex` is continuous from zero across setup, actions and checks; request occurrences count from session open. P6 checks the declared step index against that total.
- `omittedCombinations` and named-key contracts landed; P6 consumes them. The final key pattern is owned by the schema; no duplicate P6 key regex.
- Bounded static-discovery subset and explicit gaps accepted. Alias/re-export/custom/computed routing and file-based routing remain outside the supported subset.
- Unknown/shared source associations require full-scope replay; no component-precise impact claim.

## Open integration / proof boundary

1. Registration resolved: `commands/registry.ts` uses both handlers with the shared daemon dependencies above (read-only inspection).
2. C/P11: live integration must verify XML sitemap DOM extraction, cancellation/cleanup, dynamic URL matching and coverage against the target/fixture. Typechecking does not establish browser behavior or the target app route coverage. Unit fixtures already written for Slice A remain unexecuted.
3. P4's log flag `navigationSucceeded` also appears on passive steps. P6 excludes those explicitly. A click/press that reloads the same URL cannot be distinguished from a non-navigation by the current log contract and is conservatively omitted; explicit open/back/reload are recognized. No new contract field was invented.

## Continuation review

- Optional segments contribute specificity only when present. Absent optional segments no longer outrank a concrete route; equal-ranked matches are conservatively ambiguous.
- Actual coverage validates the plan against frozen run scope/configuration before reading visits.
- Abort and normal cleanup share one close promise; the browser slot is released after that cleanup finishes.

## Validation

`npm run typecheck` passed across all workspaces during implementation. No unit tests, browser smoke, git mutations or deploys. The completion line states the final typecheck result.
