# Local browser-compatibility layer — operational feasibility experiment (pre-registered)

Written before any measurement run. Everything below is frozen: workload, criteria, stopping
rules, repetition counts and run order. Deviations are recorded in `report.md`, never edited back
into this file.

Question: can the five demo profiles run reliably, repeatably and with bounded resources alongside
normal development work on this host?

Scope boundary: this study measures **operations** (lifecycle, resource use, scaling, isolation,
recovery, packaging). It does not measure fidelity, detection quality or model cost, and it does not
touch the other agents' fixtures or files. The runner/fidelity fidelity claim stays in
`sentra-fidelity/README.md`; this is a capacity and operations claim only.

## 0. Host and subject under test

- Host: Apple M3, 8 logical CPUs, 16 GiB RAM, macOS (recorded exactly in `environment/host.txt`).
- Subject: the runner's real browser layer (`apps/runner/src/browser/*`), driven by its own
  `BrowserPool`, `SessionManager`, `openExecutionSession` and frozen built-in profiles. Layer A
  (module harness) imports those modules directly; layer B (daemon) drives the same code through
  `sentra-runner` over HTTP.
- Engine: Playwright 1.65.1, Chromium 159.0.8154.6, default `chromium.launch({headless:true})`
  (`headless-shell`). No other engine exists in this runner; WebKit/Firefox are out of scope.
- Fixture: disposable copy of the public development fixture
  `apps/runner/test-fixtures/verification-app` (in-memory state, its own instance per execution).
  No held-out fidelity probes, no other agent's evaluation cases.
- Confounders are **observed, not suppressed**: this host already runs several agent sessions and a
  developer Chrome. Load average, swap, developer Chrome process count and the top CPU consumers are
  sampled before/after every run and reported with the numbers. No artificial background stress is
  started.

## 1. Workload

One execution = one fresh fixture instance (own port, own seed) + one fresh context + one page:

1. `goto /flow-a`, `waitUntil: load`, assert HTTP < 400.
2. Click `#catalog-load`; assert `#catalog-status` becomes `loaded 3` (real app assertion).
3. Click `[data-testid=add-widget]`; assert `#cart-lines` shows `Widget x1`.
4. Click `#order-place`; assert `#order-status` matches `placed ORD-…` (real POST side effect).
5. Capture a PNG screenshot > 1000 bytes (the same evidence path `execute-step` uses).
6. Assert fixture `GET /__state` reports `ordersCreated == 1` for that instance.
7. Close context; stop fixture instance; assert the port/process is gone.

Per-phase timing is taken around: browser launch, context creation, navigation, interactions,
screenshot, context close, browser close, fixture start/stop.

Profile combinations (the five frozen built-ins, round-robin where a tier needs more executions):
`desktop-baseline`, `mobile-layout`, `slow-connection`, `service-failure`, `impatient-user`.
Tier 1 uses `desktop-baseline` only, following `demo-profiles.md` (baseline first, one slot).

## 2. Criteria (fixed before execution)

Denote `R` = summed RSS of the runner process tree (harness + browser + fixture servers), sampled
every 200 ms; `F` = `vm_stat` free + inactive + purgeable pages; CPU in % of 800% total.

| Kind | Criterion | Threshold |
|---|---|---|
| Latency | execution p50 at N=1 and N=4 | ≤ 3 000 ms pre-existing fixture warm |
| Latency | execution p95, and max | p95 ≤ 5 000 ms; max below the 10 s action timeout |
| Memory | peak `R` at N ≤ 4 | ≤ 3 072 MiB (contract placeholder budget 6 144 MiB is *not* the ops criterion) |
| Memory | peak `R` at N = 8 (only if 4 passes) | ≤ 4 096 MiB |
| Memory | swap growth per tier | ≤ 256 MiB |
| Responsiveness | `F` floor during load | ≥ 1 500 MiB |
| Responsiveness | node process spawn p95 during load | ≤ max(150 ms, 2× pre-run p95) |
| CPU | runner tree mean CPU at N ≤ 4 | ≤ 400 % of 800 % |
| CPU | 1 s peak interval CPU | ≤ 700 % of 800 % |
| Reliability | failed/timeout executions, orphan processes, leaked contexts | 0 of all |
| Repeatability | CV of execution p50 across 5 reps | ≤ 25 %; identical assertions in 100 % of reps |

Isolation pass/fail (per matrix run):
- shaped context observes added latency (ping ≥ 120 ms); sibling normal contexts stay ≤ 50 ms;
- a fault declared for `POST /api/orders` fires 503 only in its own context; siblings get 201;
- a fault declared for `GET /api/orders` (the frozen `service-failure` rule) never matches this
  fixture: it must be reported as an unmatched/blocked condition, never as an app failure;
- screen settings (viewport, DPR, touch, `(pointer: coarse)`) match each context's own profile and
  never a sibling's;
- closing an adverse session restores it: a fresh context on the same pooled browser is unshaped and
  fault-free;
- all of the above must hold while the contexts share one browser process. If any check fails,
  shared-process isolation is not demonstrated and separate processes become mandatory.

Recovery pass/fail:
- closing a page outside the session leaves no leaked slot/context after `session.close()`;
- killing the owned browser is detected, the pool relaunches on the next request, and in-flight
  waits fail with an error instead of hanging;
- cancelling during a pending request resolves `close()` within the action deadline and restores
  conditions;
- after a SIGKILLed daemon, `run recover` removes the orphaned engine and marks the run failed, and a
  subsequent clean run succeeds. No developer-owned Chrome process, listener or file is touched.

## 3. Safe stopping thresholds

A tier (N) runs only if the previous tier passed. Stop the ramp and record every later tier as
`untested` if any of: an execution fails or times out; peak `R` above its budget; swap growth above
256 MiB; `F` below 1 500 MiB; mean CPU above 400 %; or tier p95 more than 2× the previous tier p95.

Hard ceiling for this study: **N = 4**. N = 5…50 are untested and are not extrapolated from 4. The
P0 ramp (1, 2, 5, 10, 20 passed, 50 untested) is recorded as *Reported* evidence from the same host
and is not re-run here except where it feeds a claim this study needs.

## 4. Repetition counts and run order

| Stage | Configurations | Measured reps |
|---|---|---|
| Phase breakdown | N=1, desktop-baseline | 5 (+1 discarded warm-up) |
| Cold start | browser launch only | 5 (+1 discarded) |
| Topology | shared browser N=4 vs 4 separate browsers, same workload | 5 each, interleaved A/B/A/B |
| Isolation | 5-profile mixed matrix on one shared browser | 5 |
| Recovery | page close, process kill, pending-request cancel | 3 each |
| Cold vs warm | same 6-step workload, cold caches vs repeat | 5 each |
| Integrated daemon | run init → session open/step/close → capacity calibrate → run end | 1 (not a latency sample) |

Order: environment capture → warm-up → phases → topology (interleaved) → isolation → cold/warm →
recovery → daemon lifecycle → cleanup verification. Each script samples host state before/after and
writes raw JSON; medians, p95 and CV are computed from the raw files only.

## 5. What each result would mean

- All criteria met at N=4: recommend a measured default concurrency of 4 with the fixtures and
  engine above, debug/QA-visible only if the agent count is unchanged.
- Criteria met at N=1–2 but not 4: recommend default 2, queue above it, and require separate
  browser processes where isolation fails.
- Any isolation failure on a shared browser: the topology recommendation becomes separate browser
  processes for adverse profiles, regardless of cost.
- Any recovery failure (orphaned engine, leaked slot): the verdict cannot be "ready" until the
  cleanup path is fixed, because "bounded resources" includes being able to stop.
