# Local browser compatibility layer — operational feasibility

Claim tested: *the five demo profiles can run reliably, repeatably and with bounded resources
alongside normal development work on this laptop.* Result: **SUPPORTED up to 4 concurrent
executions on this machine/engine/profile mix, with the restrictions below.**

Mode: Rigorous-lite (pre-registered criteria, 5 repetitions for latency and topology, 3 for
isolation/recovery/ramp; declared in `plan.md` before any measurement). Every number below is
**Verified** in this session from the raw files named in `raw/measurements.json`, except where a row
is marked *Reported* or *Estimate*.

## Verdict

**“Ready with these restrictions.”** A bounded local demo can run now: one daemon, one shared
browser, at most 4 active executions, the five frozen profiles, on this machine, headless, with a
disposable fixture per execution. It cannot claim capacity above 4, other operating systems, headed
mode, heavy applications, or a cold machine.

## Setup

| | |
|---|---|
| Host | Apple M3, 8 logical CPUs, 16 GiB, macOS 26.6.2 (25G83), arm64 |
| Engine | Playwright 1.65.1 → Chromium 159.0.8154.6, `chromium.launch({headless:true})` = headless shell |
| Subject | `apps/runner/src/browser/*`, `run/{capacity,calibration,telemetry,scheduler,resources,recovery}.ts` at commit `90ba7b5` (see `environment/subject-drift.md`) |
| Profiles | the five frozen built-ins: `desktop-baseline`, `mobile-layout`, `slow-connection`, `service-failure`, `impatient-user` |
| Fixture | copy of `apps/runner/test-fixtures/verification-app` in a throwaway git repo; one instance per execution |
| Workload | `goto /flow-a` → load catalog → assert `loaded 3` → add widget → place order → assert `placed ORD-…` → PNG screenshot → fixture-side order count == 1 → close |
| Load during the study | developers' apps plus 2–4 concurrent agent sessions; load average 3.2–8.4, 26–38 developer Chrome processes, swap in use 1 657–3 205 MiB (total 3 072–4 096 MiB) |

Observed confounder: another agent's fidelity capture (`npm exec tsx harness/capture.ts --mode
windows`) was running at 45 % CPU during the phase measurements; `raw/phases-*.json` records it.
Nothing was throttled or stopped to make numbers look better.

## Criteria scorecard

Thresholds were frozen in `plan.md` §2 before running.

| Criterion | Threshold | Measured | Verdict |
|---|---|---|---|
| Execution p50, N=1 / N=4 | ≤ 3 000 ms | 226 ms / 282 ms | pass |
| Execution p95, N=4 | ≤ 5 000 ms | 364 ms | pass |
| Execution max vs 10 s action timeout | below it | 364 ms | pass |
| Peak runner-tree RSS, N=4 | ≤ 3 072 MiB | 1 140 MiB | pass |
| Peak runner-tree RSS, N=8 (post-hoc) | ≤ 4 096 MiB | 1 989 MiB | pass, not claimed |
| Swap growth per tier | ≤ 256 MiB | 0–13 MiB | pass |
| Host reclaimable memory | ≥ 1 500 MiB | ≥ 3 328 MiB during tiers | pass |
| Node spawn p95 during load | ≤ max(150 ms, 2× pre-run) | 56.8 ms vs 48.9 ms pre-run | pass |
| Runner mean CPU, N=4 | ≤ 400 % of 800 % | 245 % | pass |
| Failures/timeouts/orphans/leaks | 0 | 0 across every measured execution and all 15 daemon phases | pass |
| CV of execution p50, 5 reps | ≤ 25 % | 3.1 % (N=1) | pass |
| Identical assertions in every rep | 100 % | 100 % | pass |

## 1. Where the time goes (N=1, 5 reps)

| Phase | Median | p95 |
|---|---:|---:|
| Browser launch (warm) | 72.6 ms | 86.2 ms |
| Fixture instance start | 58.4 ms | 83.5 ms |
| Context creation | 54.7 ms | 57.6 ms |
| Navigation (`/flow-a`, `load`) | 14.9 ms | 22.7 ms |
| Interactions + assertions | 175.8 ms | 190.4 ms |
| Screenshot capture | 32.4 ms | 34.4 ms |
| **Whole execution** | **226 ms** | **242.8 ms** |
| Context close | 2.3 ms | 2.7 ms |
| Browser close (warm) | 12.5 ms | 15.6 ms |
| Fixture stop | 2.9 ms | 3.7 ms |

Peak runner-tree RSS 579.5 MiB (median), mean CPU 74.8 %. After close the tree returns to 245.5 MiB
(the harness itself), and zero browser processes remain.

Interpretation: launch and context setup together are ~55 % of a short execution, so a demo that
runs many *tiny* scenarios pays mostly for lifecycle, not for the app. Screenshots are cheap
(32 ms, 39–53 KB); a real 5-step daemon run measured 172–385 ms per step, screenshots included.

## 2. Scaling and the ramp

One shared browser, N contexts, mixed profiles, one fixture per execution; 3 runs per tier; verdicts
produced by the runner's own `evaluateTier` with this study's budgets (3 072 MiB, 400 %).

| N | Wall p50 | Execution p50 | Execution p95 | Peak RSS | Mean CPU | Throughput | Verdict |
|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | 425 ms | 243 ms | 285 ms | 620 MiB | 104 % | 2.4/s | validated |
| 2 | 467 ms | 260 ms | 279 ms | 818 MiB | 148 % | 4.3/s | validated |
| 4 | 513 ms | 282 ms | 364 ms | 1 140 MiB | 245 % | 7.8/s | validated |
| 8* | 714 ms | 416 ms | 454 ms | 1 989 MiB | 317 % | 11.2/s | validated (post-hoc) |

\* Tier 8 was added after tier 4 passed, and is declared as a deviation: it is **not** part of the
pre-registered ceiling and not part of the recommendation.

Marginal RSS per added execution: +198 MiB (1→2), ~161 MiB/exec (2→4), ~212 MiB/exec (4→8). Latency
cost of concurrency: +16 % p50 at N=4, +71 % at N=8 versus N=1. Throughput per slot falls from 2.4/s
to 1.4/s by N=8, i.e. more slots still help but with diminishing returns.

Requested / tested / validated are distinct: the profiles document allows a requested ceiling of
1–50; this study **tested 1, 2, 4** (and 8 post-hoc); the runner's integrated `capacity.json`
**validated 1, 2, 4** for fingerprint `092a9f502acd72cc` and will admit at most 4. Nothing above 4 is
claimed.

Ramp stop rule: never triggered (no failure, no budget breach, no 2× p95 jump), so all pre-registered
tiers validated. The P0 ramp (1–20 passed, 50 untested) is *Reported*, not re-run; using 20 here
would be a 5× extrapolation from the validated 4 and is not done.

## 3. One browser with N contexts vs N browser processes

N=4, five interleaved repeats of each arm, identical workload and fixtures.

| | Shared browser, 4 contexts | 4 separate browsers | Difference |
|---|---:|---:|---:|
| Peak runner-tree RSS (median) | 1 170 MiB | 1 657 MiB | −487 MiB (−29 %) |
| Wall time (median) | 483 ms | 585 ms | −102 ms |
| Execution p50 (median of run medians) | 287 ms | 272 ms | +5.6 % for shared |
| Browser launches | 1 | 20 (92 ms median each) | — |
| Mean CPU | 226 % | 250 % | −24 pp |
| Throughput per run | 8.2–8.7/s (1 outlier 4.6) | 6.7–7.5/s | shared slightly higher |
| Browser processes at peak | 1 | 4 | — |
| Failures / leftovers | 0 / 0 | 0 / 0 | — |

Shared-browser execution latency is marginally worse (more contention in one process), but it uses
~30 % less memory and avoids 4× launch cost. Both support the isolation the five profiles need —
verified only for the shared arm below, which is the stricter case.

## 4. Condition isolation (3 reps × 11 checks, one shared browser, 6 contexts)

All 33 checks passed. The matrix ran a normal, a mobile, a throttled, a fault-injecting, an
unmatched-rule and a CPU-slowed execution at the same time in one browser process.

| Check | Observed | Expected |
|---|---|---|
| One engine, six contexts, six pages | engines=1, contexts=6, pages=6 | shared topology counted separately |
| Desktop read-back | 1440×900 @1, pointer:fine, touch 0 | profile screen |
| Mobile read-back | 390×844 @2, pointer:coarse, touch 1 | profile screen |
| No screen leak | slow/fault stay 1440×900 @1 | per context |
| Transport isolation | slow ping 160.4 ms / payload 1 225.7 ms; siblings 2.1 ms / 2.3 ms | shaped only where declared |
| Matching API fault | fault context `error 503`; sibling `placed ORD-…` | only its own context |
| Fault not forwarded | fault fixture `ordersCreated=0`; sibling `=1` | intercepted, not sent |
| Unmatched declared rule (`GET /api/orders` on a POST-only fixture) | armed, 0 occurrences, never fired; order placed | reported, not invented |
| Closed adverse session restores the pool | fresh ping 1.6 ms, order placed | controls removed |
| CPU slowdown scope | throttled/normal ratio 2.3×, 3.7×, 3.5× while concurrent | page-scoped |
| Shutdown | 0 browser processes, 0 open contexts | cleanup |

Condition records close correctly: throttled, CPU and fired-fault events end `restored`; the
unmatched rule ends `not-required`, `firedAt: null`. Injected 503s are captured as errors with
`injected: true`, not as product errors.

## 5. Recovery (3 reps × 13 checks)

All 39 checks passed.

| Failure | Result |
|---|---|
| Page closed unexpectedly | `session close` resolves in 2.0–3.8 ms; slot and context counts return to 0 |
| Owned browser SIGKILLed | in-flight work fails in ≤ 1 ms (no hang); slot released; `close` resolves; next open relaunches (enginesStarted=2) and loads the app |
| Cancel during a pending 2 MB throttled request | `close()` resolves in 2.7–4.0 ms; 0 unhandled rejections; slot released; a clean execution succeeds on the same pool |
| Daemon SIGKILLed mid-run | browser processes exit with their parent (Playwright pipe); the **run-owned app process survives** |
| `run recover` afterwards | cleans `app`, `engine`, `ctx`, `port`; 0 survivors; run marked `failed` with the owner's death as reason |
| Clean run after recovery | `run init` + `session open` succeed |

Operational consequence: a daemon crash always needs `run recover`, because the fixture server is an
orphan (one process and one port per crashed run). This is a cleanup requirement, not a leak in the
happy path: normal `session close` and `run end` left no browser, context, port or fixture behind in
any repetition.

## 6. Integrated daemon path (15/15 phases)

`run init` → `session open` → 5 `step`s (all screenshots captured, assertions met, 172–385 ms per
step) → `session close` → `capacity calibrate` → `run end` → crash/recover → clean run.

`capacity calibrate` wrote a real `capacity.json`: tiers 1, 2, 4 `validated`, `validatedSlots: 4`,
`effectiveSlots: 4`, topology 1 browser / 4 contexts / 1 page, fingerprint `092a9f502acd72cc`.

| Tier | Wall | Execution p50 | Peak RSS | Mean CPU | Swap before → after |
|---:|---:|---:|---:|---:|---|
| 1 | 884 ms | 881 ms | 611 MiB | 18 % | 3063 → 3076 MiB |
| 2 | 917 ms | 893 ms | 782 MiB | 41 % | 3076 → 3076 MiB |
| 4 | 1 456 ms | 1 006 ms | 1 134 MiB | 54 % | 3076 → 3076 MiB |

Note the environment: swap was 3 063 MiB of 3 072 MiB in use (other agents) during this phase, and the
tiers still validated with no swap growth. That is the harshest memory state observed; it also means
these latencies are pessimistic for an idle machine.

## 7. Reproducibility and packaging

Verified on this machine only:

- Dependencies: Node ≥ 22 (used 24.21.0), `playwright@1.65.1`, TypeScript/tsx for the runner. No
  native modules, no Docker, no VM.
- Browser: `~/Library/Caches/ms-playwright` = 586 MiB (`chromium_headless_shell-1255` 206 MiB,
  `chromium-1255` 377 MiB, ffmpeg 2.9 MiB). One-time `npm run install:browsers -w @sentra/runner`.
- Disk per demo run: 292 KB for a 5-step run with 5 PNGs (39–53 KB each) plus `capacity.json`.
- Architecture restriction: macOS arm64 only. No x64, Windows or Linux capacity was exercised here;
  the fidelity project's Linux CI runs are *Reported* evidence for rendering, not for capacity.
- Cold vs warm: warm launch is 72.6 ms median, and the five launches were 63.7, 59.8, 86.2, 72.6,
  74.2 ms — no downward trend, i.e. these are all warm-cache numbers. A controlled cold-cache run was
  **not** done (it needs a machine restart or a cache purge, both outside what this session may
  touch). P0's 313 ms first-launch number is *Reported*, not a controlled pair with today's 72.6 ms.
- Reproduce: `harness/*.ts` under this folder, run with
  `./sentra-fidelity/node_modules/.bin/tsx sentra-fidelity/analysis/local-operations/harness/<script>.ts`
  from the repository root, then `analyze.ts` to regenerate `raw/measurements.json`. `npm run
  typecheck -w sentra-fidelity` does not cover this folder; `tsc -p
  sentra-fidelity/analysis/local-operations/tsconfig.json` does, and passes.

## 8. Recommendations

**Measured default concurrency: 4** for this machine, engine and five-profile mix. It is the highest
tier validated by the runner's own rule, uses 1.14 GiB (7 % of RAM) and 245 % of 800 % CPU, and keeps
p95 execution latency at 364 ms. Queue above it; do not raise the cap without a new fingerprint.
Tier 2 is the cheaper fallback when the laptop is already memory-constrained; tier 1 remains the
correct setting before any calibration has run.

**Separate browser processes are required when** profiles differ in browser **launch** arguments or
need a browser-wide capability, not a context-scoped one. Concretely: the compatibility layer's
scrollbar-style profiles pass `--enable-features=OverlayScrollbar` / `--disable-features=…` at launch,
which cannot vary inside one process — those profiles must run in their own browsers. The five
runner profiles measured here need no separate processes; no isolation failure was observed on the
shared pool. If evidence must attribute memory or crashes per execution, separate processes are
needed for that reason too (+42 % memory, 4× launch cost at N=4).

**Queueing and pressure:** admission is FIFO with a 1 000-entry queue; the baseline barrier pins the
cap at 1 until every supported desktop-baseline execution finishes, and adverse work waits. After
calibration a sampler drops admission to the next lower validated tier when runner-tree RSS exceeds
the budget, keeping queued work, but it never evicts an active lease and it is inactive before
calibration. Budget with headroom (this study used 3 072 MiB, ~19 % of RAM): the product's 6 144 MiB
placeholder leaves almost no room for a developer's own work.

**Cleanup and recovery requirements:** keep `resources.json` for every run (recovery depends on it);
always close sessions through `session close`, not by closing the page; after any daemon crash run
`run recover` before the next run, or the crashed run's fixture process and port stay orphaned;
engine journaling is best-effort (synchronous child scan after launch), and the browser dies with the
daemon anyway, so the practical orphan risk is the fixture app.

**Smallest reliable demo configuration:** one daemon (`sentra-runner`), one shared headless browser,
≤ 4 contexts, the five profiles, desktop-baseline first, one disposable fixture instance per
execution, screenshots per step, 30 min execution budget + 2 min cleanup. At N=4 that is ~1.2 GiB of
runner memory and 7.8 executions/s — *Estimate*: a 20-scenario × 5-profile demo (100 executions) is
~15–30 s of browser time at the measured throughput, plus model time.

## 9. Operational findings worth fixing (not blockers)

1. **Policy denials can look like app failures.** An undeclared fixture makes the network policy
   abort a POST; the page reports `offline`, and an expectation-based check records FAIL, even
   though the run's own `policyDenials` names `mutation-not-allowed`. Observed directly in the first
   isolation attempt. Cheapest fix: treat a fresh `policyDenials` entry like a navigation refusal in
   `execute-scenario` and mark the execution BLOCKED. (Verified behaviour; no source changed.)
2. **A step command can return `ok: true` with a failed screenshot.** `purpose: "test"` without a
   `scenarioKey` produces `screenshot: failed` and `errorText` set but the command envelope is
   `ok: true`. The scenario engine checks `errorText`; a CLI-level caller must too. Verified.
3. **Peak-interval CPU telemetry is unusable above ~4 contexts.** Tier 8 reported 1 333 % of an
   800 % machine. Intervals use sample *completion* timestamps, so a delayed `ps` produces a short
   interval and an impossible burst; 8 fixture starts and exits add to it. Mean CPU (used by
   `evaluateTier`) is unaffected, so no tier verdict in this study depends on it. A `peakInterval`
   check would be wrong to enforce.

## 10. Not checked / limits

- Capacity above 4 (8 is post-hoc, 3 reps, not a claim; 20/50 untested here).
- Any other OS, architecture, or browser build; headed mode; GPU-visible behaviour.
- Heavy or real applications: the verification fixture is tiny; a React app adds renderer memory and
  paint cost that this study did not measure.
- Cold machine, cold browser cache, or a soak longer than a few minutes; no long-running drift
  measurement.
- Per-context memory and GPU memory are not exposed by Chromium here and are not estimated.
- The laptop was heavily loaded throughout; medians are conservative but noisy (p95 wall time for
  the shared arm has a 4.6–8.7/s tail).

## 11. Cheapest next measurements

1. Repeat the N=4 ramp once on the same React app the demo will use (`apps/main-fe`, port 5180) —
   the only number that would change the default.
2. A 30-minute N=4 soak with RSS sampled every 5 s — catches slow renderer growth that a 0.5 s tier
   cannot.
3. Fix the interval-CPU timestamping, then re-run tier 8 to know whether 8 is genuinely safe.
4. One run after a machine restart (clean swap, cold caches) to separate warm-host effects from the
   runner's own cost.
5. A second machine (different M-series or x64) before claiming the default anywhere else.

## 12. Deviations from `plan.md`

- **Tier 8 added** after tier 4 passed, as a post-hoc extension, clearly labelled and excluded from
  the recommendation (`plan.md` declared 4 as the study ceiling).
- **Isolation matrix, first attempt**: sibling sessions declared no fixture, so the policy blocked
  their POST by design; the run was repeated with all sessions on declared disposable fixtures. The
  original failure is reported in §9 as a finding, not hidden.
- **Page-close recovery** was first closed via the session object directly; repeated through
  `SessionManager.close` (the command path) for the reported numbers.
- **No cold-cache run** was performed, so `plan.md`'s “cold vs warm 5 each” row is only half met;
  warm values are reported and the omission is stated.
- **Superseded raw runs are kept, not deleted**: isolation `16:12:01` (blocked sibling POST, the
  finding in §9.1), recovery `16:13:17` (session bookkeeping artifact), daemon `16:14:55` and
  `16:31:46` (hung/aborted first attempts). The report quotes the latest of each, named in
  `raw/measurements.json` → `sources`.

## Reproduce

```sh
cd /Users/user/dev/personal/sentra
B=sentra-fidelity/node_modules/.bin/tsx
A=sentra-fidelity/analysis/local-operations/harness
$B $A/phases.ts            # phase breakdown, 5 reps
$B $A/ramp.ts              # tiers 1,2,4,8 with the runner's own tier rule
$B $A/topology.ts          # shared browser vs separate browsers, interleaved
$B $A/isolation.ts         # six concurrent profiles on one browser
$B $A/recovery.ts          # page close, engine kill, cancel
$B $A/daemon-lifecycle.ts  # run init → steps → calibrate → crash → recover
$B $A/analyze.ts           # raw/*.json → raw/measurements.json
./node_modules/.bin/tsc -p sentra-fidelity/analysis/local-operations/tsconfig.json
```

Files: `plan.md` (pre-registered), `environment/` (host, versions, subject drift, per-file hashes),
`harness/` (scripts), `raw/` (every measurement plus `measurements.json`), `report.md` (this file).
