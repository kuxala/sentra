# P0 findings — local engines, condition controls, capacity, worktree start

Owner: Team A. Date: 2026-11-28. Mode: Decision (technical-researcher), claims marked **V** (verified by command this session), **R** (reported by a source, not run), **?** (unknown). All experiments ran in a scratch dir outside the repo (removed afterward, see Cleanup). No product code, no repo file other than this one was written. Numbers below are copied from the raw outputs because the scratch dir is deleted.

## Answer

- Pin **`playwright@1.65.1`** (npm `latest`, published 2026-11-13) with its matching **Chromium 159.0.8154.6** (browsers.json revision `1255`, already in `~/Library/Caches/ms-playwright`; no download was needed). Local headless launch, 1440×900 and 390×844 touch contexts, transport shaping, offline, fixture-scoped API faults and strict-port worktree start are all proven on this machine. Confidence high for Chromium, none for WebKit/Firefox (not installed, not tested).
- Transport shaping is a **CDP per-page-target** control, not a per-context one (see contradictions). Everything else works per context.
- Preliminary capacity: tiers **1, 2, 5, 10, 20 passed** the frozen budgets; **50 was not run** (admission rule stopped it). This is observed preliminary evidence for a tiny fixture workload on one machine, not a product limit. Effective default stays 1 until `capacity calibrate`/P11.

## Environment (V)

| Item | Value |
|---|---|
| Host (diagnostic only) | macOS 26.6.2 (25G83), Apple M3, 8 logical CPUs, 16 GiB RAM, `vm.swapusage` used 2440 MiB before the ramp (pre-existing); Node v24.21.0, npm 11.19.0 |
| Playwright | `playwright@1.65.1` (`npm i playwright@1.65.1` in scratch; `npx playwright --version` → `Version 1.65.1`) |
| Chromium | `browser.version()` = `159.0.8154.6` in both modes below; browsers.json revision 1255 for `chromium` and `chromium-headless-shell` |
| Default mode | `chromium.launch()` → `chromium_headless_shell-1255` (UA `HeadlessChrome/159.0.8154.6`), launch 313 ms |
| New-headless mode | `chromium.launch({ channel: 'chromium' })` → full `chromium-1255` (UA `HeadlessChrome/159.0.0.0`), launch 2552 ms |
| Install (not run) | `npx playwright install chromium` would fetch `cdn.playwright.dev/builds/cft/159.0.8154.6/mac-arm64/chrome-{mac,headless-shell-mac}-arm64.zip` into the cache dir above. Cache entries were pre-existing (created 2026-11-27) and are shared; they were left in place. |
| Not needed | Docker, VMware, OS installs, emulators, remote servers: none used. |
| Other load during runs | Other agents/Chrome sessions run on this host; baseline load average 2.3–3.4 before each tier. Capacity numbers are therefore noisy-upper-bound for CPU. |

Later WebKit/Firefox (P13), from `npx playwright install --dry-run webkit firefox chromium` (V, nothing downloaded): WebKit build `webkit-2388` (`webkit-mac-26-arm64.zip`), Firefox `firefox-1572` (`firefox-mac-arm64.zip`), plus `ffmpeg-1013` (present). Install command would be `npx playwright install webkit firefox`; sizes not queried (?). CDP throttling/CPU controls below are Chromium-only (`newCDPSession` is typed under Chromium-only in `playwright-core/types/types.d.ts`; V). No cross-engine API exists for bandwidth/latency: `types.d.ts` contains no throttling/`emulateNetworkConditions` method (grep, V).

## Item 1 — Pinned engine, headless launch, no infrastructure (V)

Commands: `npm init -y && npm i playwright@1.65.1`; `node` scripts using `chromium.launch()`. Headless launch and page load of a local fixture over `http://127.0.0.1:<ephemeral>` succeeded in both modes. Recommendation: use the default **headless shell** for the pool (launch 313 ms vs 2552 ms; same engine version); keep `channel: 'chromium'` as an optional mode. Capacity numbers below are headless-shell only. Process topology for headless shell with N one-page contexts, confirmed by `ps` for N=10: 1 browser + 1 GPU + 1 network utility + N renderers (= N+3 chrome processes); harness Node process is separate.

## Item 2 — Desktop and touch contexts, isolation (V)

Context options: desktop `{viewport:{1440,900}, deviceScaleFactor:1, hasTouch:false, isMobile:false}`; mobile `{viewport:{390,844}, deviceScaleFactor:2, hasTouch:true, isMobile:true}`; both with `serviceWorkers:'block'`. Read back in-page (identical in both Chromium modes):

| | innerWidth×innerHeight | devicePixelRatio | maxTouchPoints | `ontouchstart` | `(pointer: coarse)` | `(hover: none)` | visualViewport.width |
|---|---|---|---|---|---|---|---|
| desktop | 1440×900 | 1 | 0 | false | false | false | 1440 |
| mobile | 390×844 | 2 | 1 | true | true | true | 390 |

- `page.tap()` works only with `hasTouch:true`; on the desktop context it throws `The page does not support tap. Use hasTouch context option to enable touch support.` (proves the setting is real).
- User-agent is **not** changed by `isMobile`/`hasTouch` (still `HeadlessChrome/...` on macOS). A device label would be a claim without evidence; the label must come from read-back values.
- Isolation: localStorage `k` and cookie `c=1` set in the mobile context were absent in a fresh context (`null`, `""`). Fresh context also had an empty HTTP cache (cacheable resource re-fetched from the server).
- Mobile screenshot at 390×844 scale 2 = 18.7–18.8 KB PNG.

## Item 3 — Transport controls on a disposable fixture (V)

Fixture: scratch Node HTTP server on `127.0.0.1:<ephemeral>`, `Cache-Control: no-store`, fixed payloads `/bytes/500000` (download), POST `/upload` 100000 bytes (server records receive time), `/ping`. Measurement: in-page `fetch` + `performance.now()`, plus server-side receive time for uploads. Mechanism: `const s = await context.newCDPSession(page); await s.send('Network.enable'); await s.send('Network.emulateNetworkConditions', {offline:false, latency:150, downloadThroughput:187500, uploadThroughput:93750})` (bytes/s = 1.5 Mbit/s and 750 kbit/s).

| Measurement | Unthrottled | Shaped (run 1 / run 2) | Expected |
|---|---|---|---|
| ping (5 samples) | 0.4–0.7 ms | 159.2–161.1 ms / 159.0–161.6 ms | 150 ms added (+~10 ms observed overhead) |
| 500 kB download | 1.2 ms | 2826 ms (1415 kbit/s) / 2825 ms (1416 kbit/s) | 2667 ms + 150 ms = 2817 ms |
| 100 kB upload (client) | 3.2 ms | 1223 ms (654 kbit/s) / 1230 ms (650 kbit/s) | 1067 ms + 150 ms = 1217 ms |
| 100 kB upload (server recv) | 0 ms | 1058 ms / 1068 ms | 1067 ms |
| 200 kB top-level navigation | — | 1232 ms; reload 1237 ms | 1067 + 150 = 1217 ms |

Observed throughput is ~94% (down) and ~87% (up, latency included in the client figure; server-side 1058–1068 ms matches the target) of target. Shaping is real, not a handler sleep.

Scope and leaks (V):
- Concurrent unthrottled context during the throttled run: ping 0.7–1.4 ms, download 1.9 ms. No cross-context leak.
- After `emulateNetworkConditions({latency:0, downloadThroughput:-1, uploadThroughput:-1, offline:false})` the same page returned to 0.3–0.6 ms ping / 1.2 ms download. `session.detach()` also restores (0.7 ms); a fresh context after closing a throttled one was unthrottled.
- Persists across navigation and reload on the same page (rows above).
- **Per page target only.** A second page opened in the same context was unthrottled (ping 0.3–1.1 ms) until a CDP session was attached to it (then 158–162 ms ping, 2823 ms download). A page opened via `window.open` was unthrottled even when attaching in `context.once('page')` (popup nav `duration` 4.5 ms for 200 kB) because the first request precedes attach. `context.route` did see the popup's request, so API faults reach popups but transport shaping does not. Mitigation options (not tested): block popups/new pages in the origin policy, or restrict to one page per context; whether `Browser`-level auto-attach with wait-for-debugger can close this is **?**.
- **HTTP cache bypasses shaping.** With a cacheable resource (`max-age=3600`) the second fetch took 3 ms with 1 server hit; with `Network.setCacheDisabled({cacheDisabled:true})` on the session both fetches took ~1760 ms and hit the server (3 total hits). Cache policy for shaped executions: `serviceWorkers:'block'`, `setCacheDisabled(true)`, and fixture `Cache-Control: no-store`; fresh context per execution.
- `Network.emulateNetworkConditionsByRule` is accepted by Chromium 159 (returned a `ruleIds` array with `urlPattern:''`), but its matching/scope/reset was **not** exercised (?). Not recommended for P2 until tested.

Offline (V), trigger at an action boundary: `await context.setOffline(true)` after a completed Load click; offline at t=1 ms; next click failed with `neterror` at t=67 ms; `setOffline(false)` at t=2003 ms (2 s window); Retry click then loaded at t=2051 ms. A second context's `/ping` during the window succeeded (no leak). CDP `Network.emulateNetworkConditions({offline:true})` also blocks fetch (`fail`) and restores (`ok`). `setOffline` is a context-level Playwright API and is the simpler choice for offline; it must be reset in a `finally`/context-close path (closing the context discards it).

CPU slowdown (V): `session.send('Emulation.setCPUThrottlingRate', {rate:4})` per page target. Fixed JS loop (3e7 iterations): page F 30.1 ms / 19.6 ms unthrottled (two runs, warm-up noise) → 81.6 ms at rate 4 (~4× a 20 ms baseline); page G in another context 21.0 ms while F throttled (also concurrently: F 82 ms, G 21.1 ms); a second page in F's own context 21.0 ms while F throttled (page-scoped, not context-scoped); reset with `rate:1` → 19.6 ms. It slows renderer main-thread JS only; no claim of hardware equivalence. Capability gate: Chromium only; must be attached per page; off by default.

## Item 4 — API fault injection (V)

Mechanism: `context.route(predicate, handler)` matched on origin + pathname + method + per-rule occurrence counter, installed on one context after setup; unmatched requests call `route.continue()`. Fixture app has a 3 s AbortController deadline on `/api/items`. Results:

| Fault | Observation |
|---|---|
| HTTP 503, GET `/api/items` occurrence 2 | UI: `loaded 3` → `error 503` → (Retry) `loaded 3`. Events: `unmatched-occurrence#1`, `matched#2`, `fulfilled:503`, `unmatched-occurrence#3`. Server `/api/items` hits = 2 (the faulted request was fulfilled in the browser and never forwarded). |
| HTTP 429, occurrence 1 | `error 429`, Retry → `loaded 3`. |
| Delay 1500 ms then `route.continue()` | Mid status `loading` at 300 ms; total 1546 ms to `loaded 3`; an unmatched `/ping` in the same context took 5.9 ms. |
| Timeout: hold 5000 ms (app deadline 3000 ms) | UI showed `timeout` at 3046 ms with Retry visible; `route.continue()` after the hold did not throw but server `/api/items` hits after release = 0 (request already aborted by the app, never reached the server); Retry → `loaded 3`. |
| POST `/api/submit` occurrence 1 → 503 | First call status 503, second 200; server submits delta = 1 (expected 1): faulted mutating request never reached the server, unmatched second one did. |
| Second context | Same 503 rule armed in context A only; context B's second Load → `loaded 3`. Faults do not leak across contexts. |
| Off-origin guard | `context.route(u => origin !== base, r => r.abort('blockedbyclient'))`: fetch to `https://example.invalid/x` blocked and recorded in `denied`. |

Gaps: `context.route` does not see service-worker traffic, hence `serviceWorkers:'block'` is mandatory. Popups are covered by `context.route` (seen above) but not by transport shaping.

Impatient-user behaviours (V, fixture with 800 ms server hold and no duplicate guard): two `click({noWaitAfter:true})` at t=34 ms and t=199 ms (150 ms interval) while pending → server side effects 2 (the second click happened while `saved` text was still empty); `dblclick` → 2 side effects; click then `reload()` at 200 ms → server still recorded 1 side effect; click then `goForward()`/`goBack()` sequence ran with no runner error. Timing of repeated actions is controllable and detectable; assertions must count server-side effects on the per-attempt fixture.

## Item 5 — Disposable worktree, strict port, dependencies (V)

Target: `.ai/PROJECT.md` does not locate the target app, so this repo's `apps/main-fe` at HEAD `61b43edc7589f78ca7716d8a1c2ffaec94b1c7d2` was used as the stand-in app. the target app itself was **not** tested (see contradictions).

Commands: `git worktree add --detach <scratch>/wt 61b43ed…` → `git -C wt status --porcelain` empty. Start from `apps/main-fe`: `node ../../node_modules/vite/bin/vite.js --port <P> --strictPort --host 127.0.0.1` (Vite 8.4.0). `<P>` from binding port 0 and closing it (small race window; P2 should retry on collision, not auto-switch).

- Startup: HTTP 200 in 219 ms; `<title>Sentra</title>`.
- Identity: `lsof -nP -iTCP:<P> -sTCP:LISTEN` PID equals the spawned child PID; `lsof -p <pid> -d cwd` = the worktree's `apps/main-fe`; served title `Sentra` equals `git show HEAD:apps/main-fe/index.html` while the developer's dirty tree serves `Sentra — Mission Control` (discriminates worktree vs developer tree). Developer ports 5180/5181 were not listening and were never touched; port 5180 is in `vite.config.ts` and was always overridden.
- Collision must fail: second Vite on the same port → exit 1 (here via Vite's own check: `Error: Found another Vite dev process for this project at http://127.0.0.1:<P>/ (PID …)`, same project directory); foreign `net` listener on 127.0.0.1 → exit 1 `Error: Port <P> is already in use`; listener on `0.0.0.0` → exit 1. No port switch occurred.
- Stop: `SIGTERM` → exit code 143, port freed.
- **Dependency linking finding.** Symlinking the whole `node_modules` (`ln -s <repo>/node_modules wt/node_modules`) is **unsafe for workspaces**: `@sentra/contracts` resolves to `/Users/user/dev/personal/sentra/packages/contracts/src/index.ts` (the developer's dirty tree), Vite served it via `/@fs/Users/user/dev/...`, and the app threw `The requested module '…/contracts/src/index.ts' does not provide an export named 'RaceEventSchema'` (blank page). It also leaves `?? node_modules` in `git status` because `.gitignore:26` is `node_modules/` (directory-only pattern; symlink not matched). Working approach: create a **real** `wt/node_modules` directory, symlink each root entry to the repo's `node_modules/<entry>` except `@sentra`, and create `wt/node_modules/@sentra/{api,contracts,main-fe}` as relative symlinks into the worktree (`../../packages/contracts`, etc.). Result: `import.meta.resolve('@sentra/contracts')` → worktree path, `git status --porcelain` empty (real dir matches `node_modules/`), page loaded with zero console/page errors, only same-origin and `/@fs` requests for worktree contracts and Vite's client env. Compatibility must still be validated per target (lockfile/package.json equality or a start-and-identity check); P8 owns that.
- `PORT` env: no `process.env.PORT` reference found in Vite's `dist/node` chunks or `cli.js` (grep, not executed), and `apps/main-fe/vite.config.ts` pins `port: 5180, strictPort: true`. A start command that only sets `PORT` would target the developer's 5180. Start commands for Vite apps need `--port {port}`.
- Browser-local-only checks on the app: 27 same-origin requests, all `GET`, 0 off-origin attempts (denied list empty); localStorage written in one context absent in another context.
- Independent fixture state per attempt: two `startFixture()` instances had distinct ids; a POST to A left B's `submits` at 0 (V). Reset policy = new instance per attempt, as planned.

## Item 6 — Bounded capacity ramp (V, preliminary)

Frozen **before** running: workload, budgets and stop rule.

- Workload per execution (fresh fixture instance per execution on its own ephemeral port; fresh context; `serviceWorkers:'block'`; off-origin abort; 10 s default action timeout): navigate → Load (tap on mobile) → assert `loaded 3` → fill → Submit → assert `saved` → in-page fetch of 200 000 bytes (`no-store`) → PNG screenshot (size > 1000 B, then deleted) → assert fixture server-side submit count → close context. Profiles round-robin: `desktop-baseline` (1440×900), `mobile-layout` (390×844, scale 2, touch), `slow-connection` (150 ms / 1.5 Mbit down / 750 kbit up, cache disabled), `service-failure` (503 on first `/api/items`, then Retry), `impatient-user` (2 submits 120 ms apart; expect 2 side effects). Tier 1 = desktop-baseline only; tier 2 = baseline + mobile.
- Topology: one Node harness process → one headless-shell browser process per tier → N contexts × 1 page each (all started with `Promise.all`; peak contexts/pages reached N in every tier).
- Budgets: summed RSS of harness + browser process tree ≤ 6144 MiB (RSS double-counts shared pages, so conservative); mean CPU ≤ 600% (of 800%); stage deadline 120 s; action timeout 10 s; swap growth ≤ 256 MiB; zero failed/timed-out executions with identical expected results.
- Admission rule: run the next tier only if the previous passed and projected peak RSS (= previous peak + marginal MiB per execution × added executions, marginal from the last two tiers) ≤ 90% of the RSS budget (5530 MiB). Otherwise stop and record the tier as untested.
- Telemetry: separate sampler process, `ps -axo pid,ppid,rss,time,command` every 500 ms on the descendant tree of the harness (CPU from cumulative `time` per PID; exiting processes may lose their last interval). Unsupported: per-context memory (Chromium does not expose it here), GPU memory, host-wide CPU%.

Raw results (each row one tier, one run; no repetition):

| Tier | Mix | Wall | Pass/fail/timeouts | Peak contexts / pages | Chrome procs peak | Idle tree RSS | Peak tree RSS sum | CPU s total (harness) | Mean CPU | Peak 0.5 s CPU | Exec ms p50 / max | Throughput | Samples |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | baseline | 1123 ms | 1/0/0 | 1 / 1 | 4 | 320 MiB | 471 MiB | 0.33 (0.06) | 29% | 20% | 1123 / 1123 | 0.89 /s | 5 |
| 2 | baseline, mobile | 1068 ms | 2/0/0 | 2 / 2 | 5 | 292 MiB | 565 MiB | 0.53 (0.14) | 50% | 34% | 1068 / 1068 | 1.87 /s | 5 |
| 5 | one of each of 5 | 2606 ms | 5/0/0 | 5 / 5 | 8 | 340 MiB | 917 MiB | 1.15 (0.18) | 44% | 58% | 1129 / 2606 | 1.92 /s | 7 |
| 10 | 2 of each | 2654 ms | 10/0/0 | 10 / 10 | 13 | 351 MiB | 1443 MiB | 2.10 (0.28) | 79% | 104% | 1222 / 2654 | 3.77 /s | 7 |
| 20 | 4 of each | 2891 ms | 20/0/0 | 20 / 20 | 23 | 342 MiB | 2542 MiB | 3.98 (0.45) | 138% | 142% | 1598 / 2891 | 6.92 /s | 8 |
| 50 | — | not run | — | — | — | — | — | — | — | — | — | — | — |

Swap used before/after each tier: 2440.69→2440.69 MiB (tiers 1–5), 2432.69→2432.69 MiB (tiers 10–20). Load average before tiers: 2.3–3.4.
Admission log: marginal RSS 151, 94, 117.3, 105.2 MiB per added execution for tiers 2, 5, 10, 20; tier 50 projected **5839 MiB > 5530 MiB limit** → stopped before tier 50 (marginal 109.9 MiB × 30 + 2542). All tiers 1–20 passed every budget. The exec-ms slow tail is the shaped profile (200 kB at 1.5 Mbit ≈ 1.2 s) plus the 0.8 s submit hold.

Interpretation limits (honest): runs are 1–3 s long, only 5–8 telemetry samples, so peak RSS/CPU are sampling-limited and likely understated; one run per tier; Chrome-family process counts per kind in the raw samples include transient helper processes whose command lines mention "chrom", so use the topology N+3 confirmed with `ps`; other applications were using the host; the workload is a tiny fixture page and says nothing about a heavy real app; 50 is **untested** and must not be extrapolated; only headless shell was measured; the harness itself (fixture servers, Playwright client) is included in the measured tree. C revalidates the integrated workload in P11 before any capacity claim.

## Capability matrix (Chromium 159.0.8154.6, Playwright 1.65.1, headless shell)

| Capability | Status | Mechanism / scope |
|---|---|---|
| Desktop and touch screen settings | supported, read-back verified | `newContext({viewport, deviceScaleFactor, hasTouch, isMobile})`, per context |
| Bandwidth (down/up) + added latency | supported | CDP `Network.emulateNetworkConditions`, **per page target**; not inherited by new pages/popups; popups unshaped |
| Cache bypass of shaping | must be disabled | `Network.setCacheDisabled(true)` per page session + `no-store` + `serviceWorkers:'block'` |
| Temporary offline/reconnect | supported | `context.setOffline()` (per context) or CDP offline (per page) |
| API delay/timeout/HTTP error | supported on fixtures | `context.route` with method/path/occurrence; per context; fulfilled errors never reach the server |
| Repeated action timings | supported | `click({noWaitAfter:true})` at intervals; server-side effect count observable |
| CPU slowdown | supported (optional) | CDP `Emulation.setCPUThrottlingRate`, per page target, JS main thread only; reset with rate 1 |
| `Network.emulateNetworkConditionsByRule` | unproven | accepted by the browser; matching/reset untested |
| Popups / extra pages: transport + CPU | unsupported (leaks unshaped) | needs policy: block popups or one page per context |
| WebKit/Firefox equivalents | unknown (not installed) | P13 |

## Contract inputs for P1 (Team B)

`packages/contracts/src/run.ts` must be able to carry the following (names are suggestions; B owns schemas).

BrowserProfile (frozen per execution, with revision and hash):
- `id` (five bundle ids), `revision`, `hash`.
- `engine`: `{name: 'chromium'|'webkit'|'firefox', version (e.g. 159.0.8154.6), launchMode: 'headless-shell'|'chromium-new-headless'}`, plus diagnostic `hostOs` (never coverage).
- `screen`: intended `{width, height, deviceScaleFactor, hasTouch, isMobile}` and applied read-back `{innerWidth, innerHeight, devicePixelRatio, maxTouchPoints, pointerCoarse, hoverNone}`.
- `network`: `{mode: 'normal'|'shaped', latencyMs, downloadKbit, uploadKbit}` plus applied/observed `{observedLatencyMs, observedDownloadKbit, observedUploadKbit}`; `scope: 'page'`; `cacheDisabled: boolean`; `serviceWorkers: 'block'`.
- `offline` (optional): `{afterStepId or trigger, durationMs, requestedAt, offlineAt, onlineAt, observedReconnectAt}`.
- `api` (optional): `{method, path (relative), occurrence, mode: 'delay'|'timeout'|'http-error', delayMs/holdMs, appDeadlineMs, status, bodyRef, armedAt, restoredAt}`.
- `user`: `{action: 'normal'|'repeat-submit'|'double-click'|'refresh-pending'|'back-pending', count, intervalMs, trigger}`.
- `cpu`: `{rate: number | null, scope: 'page'}`.
- `capabilityGaps`: array of `{capability, status: 'supported'|'unsupported'|'unproven', reason}` (e.g. `popup-transport-unshaped`).
- Execution key = scenario + engine + profile revision (per demo-profiles).

ConditionEvent: `{executionKey, kind: 'scheduled'|'armed'|'matched'|'unmatched'|'fired'|'released'|'fulfilled'|'restored'|'failed-to-apply', ruleId, at (ms epoch), occurrenceSeen, status?, detail?}`; planned/injected events kept separate from unexpected page/console/request errors.

CapacityResult / `capacity.json`:
- `requested`, `tested[]`, `validated`, `effective`, `hardCeiling: 50`, `untested[]` with `{tier, reason}` (here: 50 with projected RSS over limit).
- `machine`: `{os, osVersion, arch, cpuModel, logicalCpus, memoryBytes, node, playwright, engine, engineVersion, launchMode}` and a `fingerprint` for engine/profile mix.
- `workload`: `{id, hash, description, perExecutionSteps, profileMix}`; `topology`: `{browserProcesses, contextsPerBrowser, pagesPerContext}`.
- `budgets`: `{maxPeakRssSumMiB, maxMeanCpuPct, stageDeadlineMs, actionTimeoutMs, maxSwapGrowthMiB, admissionRssHeadroom}`.
- Per tier: `{tier, mix, wallMs, executions, passed, failed, timeouts, errorSamples, peakContexts, peakPages, peakProcessesByKind, idleRssMiB, peakRssSumMiB, cpuSecondsTotal, harnessCpuSeconds, meanCpuPct, peakIntervalCpuPct, execMsP50, execMsMax, throughputPerSec, swapUsedMiBBefore/After, loadAvgBefore, sampleCount, sampleIntervalMs, pass, failReasons}`; telemetry fields nullable with an `unsupported` reason (per-context memory, GPU memory, host CPU%).
- Process, context and page peaks are separate numbers; never label contexts as processes or devices.

Missing measurements imply one browser slot; neither `validated` nor `effective` may exceed the last tier with evidence for the same machine/engine/mix fingerprint.

## Open / contradictions (reported, not reinterpreted)

1. **Per-context vs per-page transport control.** `.ai/architecture/README.md`, `index.md` and `demo-profiles.md` assume per-context bandwidth/latency; the only working mechanism is per CDP page target (not inherited by new pages/popups). P2 must enforce one page per context or block popups; P1 profile `scope` should say `page`.
2. **`{port}` / `PORT` start-command rule.** The locked decision says the start command takes the port from `{port}` or `PORT`. Vite (the only app tried) ignores `PORT` (no reference found by grep, not executed) and `main-fe` pins 5180; a `PORT`-only command would hit the developer's port. Needs `--port {port} --strictPort` for Vite; the target app's actual start command/framework is unknown.
3. **Target app not located.** `.ai/PROJECT.md` does not give its path; item 5 used `apps/main-fe` as a stand-in. Dependency/identity findings are indicative, not proof for the target app.
4. **"Safely link compatible dependencies"** — whole-directory `node_modules` symlinks are unsafe for npm workspaces (see item 5); P8 must use the per-entry plus worktree-local `@sentra` link, or reject workspace targets. Also Vite 8 refuses a second dev server in the **same** project directory even on a different port (different worktrees are fine).
5. **Cache policy** — shaping is bypassed by the HTTP cache; plan says "explicit repeatable cache policy", which is now `setCacheDisabled` + no-store + SW block; real apps with SW or cache-dependent behavior change under it.
6. **Capacity tier 50 untested** by the pre-declared admission rule, not by failure. No claim for 50. Observed 20 passed only for the tiny fixture workload.
7. **Not verified (?):** `emulateNetworkConditionsByRule`; popup shaping workaround; WebKit/Firefox anything; full-chromium (`channel:'chromium'`) capacity; screenshots of a heavy app; repeatability across runs (single run per tier); the target app.

## Recommended pins for P2

`playwright` exact `1.65.1` (no caret) in root `package.json`/lockfile (P2 owns), browsers installed with `npx playwright install chromium` (headless shell + full chromium revision 1255, Chromium 159.0.8154.6). Record `browser.version()` and `launchMode` in every label.

## Cleanup evidence

- Worktree: `git worktree remove --force <scratch>/wt && git worktree prune`; afterwards `git worktree list` shows only the main checkout and `.claude/worktrees/agent-a15ff84c43c6ed897` (unchanged from before; not mine), `ls <scratch>/wt` → not found; real `node_modules` of the repo untouched (45 entries before/after).
- Vite processes: all spawned instances exited (codes 143/1 as recorded); `lsof -iTCP -sTCP:LISTEN` showed no node/vite listeners afterward.
- Browsers: every `chromium.launch()` was closed (`browser.close()`); `pgrep -fl "sentra-p0-scratch|sampler.mjs|chrome-headless-shell"` found no remaining process of this spike (the only Chrome processes belong to another tool's `ms-playwright-mcp` profile). Fixture servers closed in each script; samplers killed with SIGTERM.
- Scratch dir `/private/tmp/claude-501/sentra-p0-scratch` (scripts, `node_modules`, screenshots, logs) removed after this document was written. The shared `~/Library/Caches/ms-playwright` cache was pre-existing and left in place.
- No commit, push, or edit of any repo file other than this one; ports 5180/5181 never bound.
