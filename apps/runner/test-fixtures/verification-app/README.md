# Verification fixture app (P11 Slice A)

Controlled, dependency-free Node app for manual Sentra integration. Never the target app evidence; its results never enter real-demo counts. No external network, no database; same-origin only; state is in memory.

Status: server, identity, payload, API and patch arithmetic were smoke-tested with curl and Node. The page itself has **not** been driven in a browser yet (P11 does that).

## Start

```bash
node server.mjs --port <n> [--seed <s>]     # PORT env accepted only when --port is absent
```

- Binds `127.0.0.1:<n>` strictly. If the port is taken (probed on 127.0.0.1 and ::1, then `listen`), it exits 1. Missing/invalid port (including an unreplaced `{port}`) exits 2. It never falls back to another port.
- Prints one JSON line on stdout when ready: `{"event":"listening","url":...,"port":...,"seed":...,"instanceId":...,"pid":...}`.
- SIGINT/SIGTERM exit 0. No npm install needed (Node >= 20).

## Endpoints

| Method + path | Purpose |
|---|---|
| GET `/__identity` | `{fixture:"sentra-verification-app", version, instanceId, seed, port, pid, startedAt}`. Validate before use: fixture name, expected seed, expected port. |
| GET `/__state` | `{instanceId, seed, counters, lastOrder}` for server-side side-effect counts |
| GET `/`, `/flow-a`, `/flow-b` | Pages (all `Cache-Control: no-store`) |
| GET `/payload` | Exactly 200000 bytes, `Cache-Control: no-store`, `content-length` set |
| GET `/payload/<n>` | Exactly n bytes (1..2000000), same headers. P0 used 500000 for download calibration |
| GET `/api/items` | Catalog, 3 items. UI deadline 3000 ms |
| POST `/api/orders` | Body `{totalCents, lines}`. Mutates: `ordersCreated`, `lastOrder`. 201 `{orderId, totalCents}` |
| POST `/api/giftcards/redeem` | Mutates `redemptions`. 200 `{code, amountCents:500}` |
| GET `/api/ping`, GET `/api/hang?ms=5000` | Unmutating helpers (hang default 5000 ms, then 200) |
| any `/api/*` | Optional `?delayMs=<n>` (hold response, max 30000) and `?status=<400-599>` (forced error) for standalone use |
| GET `/redirect-offorigin` | 302 to `http://example.invalid/` (must be blocked by runner origin policy) |

Page query params for manual walkthroughs: `apiDelayMs`, `apiStatus` (forwarded to every UI API call as `delayMs`/`status`); `scriptError=1` throws `fixture-script-error` 200 ms after load (use to get an identical script error on baseline and patched sides).

Home page also has: payload fetch button (`payload-result` shows bytes and ms), off-origin popup/fetch probes (`offorigin-*`).

Counters (`/__state`): `apiRequests, itemsRequests, itemsServed, ordersReceived, ordersCreated, giftcardRequests, redemptions, payloadRequests`. `ordersReceived` counts requests that reached the server; a browser-fulfilled fault never increments it.

## Flows and stable selectors (`data-testid`)

**Flow A, cart** (`/flow-a`): `catalog-load` -> `catalog-status` (`idle`, `loading`, `loaded 3`, `error <status>`, `timeout`, `offline`) -> `catalog-retry` (visible after failure). `add-widget`, `add-gadget`, `add-gizmo`, `cart-subtotal`, `coupon-apply`, `cart-total`, `order-place` (disabled while pending), `order-status` (`idle`, `placing`, `placed ORD-<n>`, `error <status>`, `timeout`, `offline`), `order-retry`.
Order ids are `ORD-<1000 + seedhash % 9000 + n>`: seed-dependent, so cross-instance leakage is visible.

**Flow B, gift card** (`/flow-b`, passes at baseline): `gift-subtotal` ($30.00), `gift-redeem` (disabled while pending), `gift-status` (`idle`, `redeeming`, `redeemed`, `error <status>`, `timeout`, `offline`), `gift-retry`, `gift-total`.
Expected: click redeem -> `gift-status` = `redeemed`, `gift-total` = `$25.00`.

Footer `instance` shows instance id and seed.

## The defect (flow A)

Repro: Load catalog -> Add Widget ($12.50) -> Add Gadget ($7.99) -> subtotal `$20.49` -> Apply SAVE10 (10% off).
- Expected `cart-total`: `$18.44`.
- Observed at baseline: `$20.39` (`applyDiscount` subtracts the percent as 10 cents).

Both flows share `src/shared.js` (`applyDiscount`, `formatCents`, `callApi`). Flow A calls `applyDiscount({kind:"percent"})`, flow B calls `applyDiscount({kind:"flat"})`.

### Good patch (fixes A, B still passes: A `$18.44`, B `$25.00`)

```diff
--- a/src/shared.js
+++ b/src/shared.js
@@ -18,7 +18,7 @@ export function sumCents(values) {
 export function applyDiscount({ cents, amount, kind }) {
   if (kind === "percent") {
-    return Math.max(0, cents - amount);
+    return Math.max(0, Math.round((cents * (100 - amount)) / 100));
   }
   return Math.max(0, cents - amount);
 }
```

### Regression patch (fixes A, breaks B: A `$18.44`, B `$0.00` instead of `$25.00`)

```diff
--- a/src/shared.js
+++ b/src/shared.js
@@ -17,10 +17,7 @@ export function sumCents(values) {
  * kind "flat": amount is a number of cents taken off.
  */
 export function applyDiscount({ cents, amount, kind }) {
-  if (kind === "percent") {
-    return Math.max(0, cents - amount);
-  }
-  return Math.max(0, cents - amount);
+  return Math.max(0, Math.round((cents * (100 - amount)) / 100));
 }
```

Both diffs were generated with `git diff` against a baseline commit and checked by running `applyDiscount` in Node (baseline A `$20.39`/B `$25.00`; good `$18.44`/`$25.00`; regression `$18.44`/`$0.00`). Apply with `git apply` from the fixture root (or edit by hand).

## Manual integration walkthrough

1. **Copy outside the repo and baseline it**
   ```bash
   cp -R apps/runner/test-fixtures/verification-app ~/dev/personal/sentra-fixture-work/verification-app
   cd ~/dev/personal/sentra-fixture-work/verification-app
   git init && git add -A && git commit -m baseline     # disposable baseline, defect committed
   ```
   Keep the copy out of Sentra's workspaces and git. Delete it at the end.
2. **Eligible defect:** HEAD contains the defect, so the flow A repro must fail on clean HEAD (before-fail). In the fix worktree apply the good patch -> repro passes (after-pass), flow B passes.
3. **Regression rejection:** reset the fix worktree, apply the regression patch -> flow A passes, flow B fails; verification must reject.
4. **Dirty-only defect (must be ineligible before fix dispatch):** in a fresh copy apply the good patch and commit, then re-introduce the defect only as an uncommitted edit (`git apply -R good.diff`). Clean HEAD passes the repro, so the finding is ineligible.
5. **Equal script errors on both sides:** run flow B with `?scriptError=1` on baseline and on the patched instance. Same `fixture-script-error` on both, so it cannot count as a regression-detection difference.
6. **Missing required scenario evidence / changed repro or patch hashes / full-scope replay for shared-file impact:** runner-side checks. The fixture supplies the shared-file case (`src/shared.js` is touched by both flows, so a patch there needs full-scope replay) and nothing else.
7. Each baseline/patched/attempt gets its own instance and port: `node server.mjs --port <free> --seed <attemptSeed>`. Remap the fault match to the new port; match by method and path only.

## Five profile conditions on this fixture

| Profile | What to exercise here | Expected UI / evidence |
|---|---|---|
| desktop-baseline (1440x900) | Flow A repro and flow B | Defect `$20.39` at baseline, flow B `$25.00` |
| mobile-layout (390x844, scale 2, touch) | Tap path through both flows | Same totals; screenshot at 390 wide |
| slow-connection (150 ms, 1.5 Mbit down, 750 kbit up) | Home `payload-fetch` (`/payload`, 200000 B no-store) and `/payload/500000` | Transfer ~1.2 s (200 kB) and ~2.8 s (500 kB) per P0 numbers; `catalog-status` shows `loading` then `loaded 3`. Handler delay alone is not throttling |
| service-failure (desktop) | One fault below on the same request in the same context | `error 503`/`error 429` + Retry -> recovery; `timeout` + Retry -> recovery |
| impatient-user (desktop) | Repeat click/double-click on `order-place` or `gift-redeem` while pending (use a delay fault to hold it); refresh/back while pending | Button is disabled while pending, so extra clicks are no-ops; assert `/__state` `ordersReceived`/`ordersCreated` (expected 1), no duplicate side effect, recovery after reload |

Temporary offline: trigger at a declared step (e.g. after `catalog-load` click); expect `offline` + `catalog-retry`; after reconnect Retry -> `loaded 3`.

## Fault matching (method + relative path + occurrence)

App deadline 3000 ms; held request 5000 ms; runner action timeout 10000 ms. Match on pathname and method only (query ignored). Occurrence counts per rule, per context.

| Method + path | UI trigger | delay (< 3 s) | timeout (hold 5 s) | http-error 429/503 |
|---|---|---|---|---|
| GET `/api/items` | `catalog-load` / `catalog-retry` | `loading` then `loaded 3` | `timeout` at ~3 s, retry visible | `error 503`, Retry -> `loaded 3` |
| POST `/api/orders` | `order-place` / `order-retry` | `placing` then `placed ORD-*` | `timeout`; request aborted by app | `error 503`, no server `ordersCreated` change |
| POST `/api/giftcards/redeem` | `gift-redeem` / `gift-retry` | `redeeming` then `redeemed` | `timeout` | `error 503`, Retry -> `redeemed` |

A fault fulfilled in the browser never reaches this server, so server counters prove no forwarded mutation. Unmatched occurrences must pass through (`route.continue()`). Arm faults only after setup is ready; remove before releasing the context.

## Seed and reset

- `--seed <s>` sets `seed` in `/__identity`, the order id base and `instanceId` (`<seed>-<port>-<random>`). Counters start at 0 on every start.
- Reset rule: there is no reset endpoint. Each attempt starts a new process (new port, new seed value, new `instanceId`); the old one is killed.
- Verify identity (fixture name, seed, port) before running and `/__state` counters zero before the first action.
- Cross-instance check: POST to instance A must leave instance B counters at 0.

## Capacity workload notes

- One fixture process per execution, each on its own port; fresh context; `serviceWorkers: block`.
- Suggested per-execution steps (matches the P0 shape): navigate `/flow-a` -> Load catalog -> assert `loaded 3` -> add Widget -> place order -> assert `placed` -> `/payload` fetch (200000 B, no-store) -> screenshot -> assert `/__state` `ordersCreated` = 1 -> close.
- Budgets, tier stop rule and admission formula are predeclared by C before the ramp (1, 2, 5, 10, 20, 50); record fixture processes in the measured tree. Label untested tiers; never claim 50 without a passing 50 run.
- Idle fixture process footprint is small (a single Node process, no dependencies); measure it rather than assuming.

## Runner commands — TBD at P11 execution (fill from apps/runner once implemented)

Not written yet. Do not invent syntax here. At P11 fill in: start command with the `{port}` placeholder (e.g. `node server.mjs --port {port} --seed <seed>`), run init (fixture declaration), session/repro/baseline/fix-verify commands, profile selection, capacity calibrate, cancellation/deadline commands, and expected outputs, copied from `apps/runner`.

## Cleanup

Kill every fixture process (`pkill -f 'server.mjs --port'` only for the ports you started), remove the disposable copy and any scratch worktrees. List retained fix worktrees in the P11 log.
