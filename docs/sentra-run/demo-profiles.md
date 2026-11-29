# Local demo profiles and capacity

Accepted demo design; implementation and capacity measurements are pending. Coverage wording: **desktop/mobile web under simulated conditions**.

## Independent configuration layers

| Layer | Choices | Rule |
|---|---|---|
| Engine | Chromium first; WebKit and Firefox after P11 | Engine is independent of screen and fault settings; unsupported combinations are Blocked, never silently substituted |
| Screen | Desktop; small touch screen | Explicit viewport, device scale, touch and input settings; no device/OS claim |
| Network | Normal; bandwidth/latency shaping; scheduled temporary offline | Browser transport only; never change the developer's machine-wide network |
| API | None; selected response delay; application timeout; selected HTTP error | Separate rules from transport slowdown; only controlled disposable fixtures |
| User | Normal; double-click/repeated submit; refresh/back while pending | Record exact action order, count, interval and pending-state trigger |
| CPU | Off by default; optional Chromium slowdown | Capability-gated approximation; not a measured hardware/device equivalent |

No VMware, Windows installation, Android/iOS emulator or real-device setup is required. Browsers and the app run locally and headlessly in the background; the report opens afterward. Docker/remote browser servers are deferred, not the default or a prerequisite. The reported host OS is diagnostic metadata, never additional platform coverage. Playwright WebKit is not Safari on an iPhone.

## Five named demo profiles

Values below are initial configurable demo settings, not measured device characteristics. P0 validates the mechanism and units; P11 records the actual applied settings. Freeze the resolved settings before testing. Changes create a new profile revision/hash rather than overwriting evidence.

| Profile id | Screen | Network | API | User |
|---|---|---|---|---|
| desktop-baseline | 1440 × 900, scale 1, no touch | Normal | No injection | Normal actions |
| mobile-layout | 390 × 844, scale 2, touch enabled | Normal | No injection | Touch-compatible actions |
| slow-connection | Desktop | Initial target: 150 ms added request latency, 1.5 Mbit/s download, 750 kbit/s upload | No injection | Normal actions; assert loading and recovery |
| service-failure | Desktop | Normal | One selected fixture request: delay, timeout, 429 or 503 response, with recovery | Normal actions; assert error/retry/recovery behavior |
| impatient-user | Desktop | Normal | None by default; fixture delay may hold an action pending when explicitly selected | Double-click, repeated submit or refresh/back at a recorded pending-state trigger |

These are selected scenarios, not a Cartesian product of every engine, screen, network and fault. Begin with Chromium. Each profile has an explicit list of executions and expected outcomes. Temporary offline is a supported network variant (initial 2-second window after a recorded step, followed by reconnect), not a sixth mandatory profile. Optional CPU slowdown is recorded as a modifier, never silently enabled.

## Scenario scheduling and concurrency

1. Map on the normal connection. Run selected desktop-baseline executions first, in parallel up to the effective measured slots (the user lifted the earlier one-slot cap on 2026-11-28; one slot applies only until calibrated). Do not start adverse-profile executions until baseline completes; baseline product failures remain recorded, while a failed capacity/fixture gate does not authorize more load.
2. Queue the other four profiles afterward. Run them with a bounded browser-execution pool at the effective measured limit. Five profiles do not mean five workers, VMs or model agents. Bound total run time and retain blocked/unrun entries when the budget ends.
3. Configuration may request 1–50 concurrent browser executions, including targets of 10–50. Default effective concurrency is 1 until measured. Effective limit is the minimum of requested limit, validated capacity for the current machine/engine/profile mix, hard ceiling 50 and available queued work. A ten-execution plan cannot demonstrate fifty active executions.
4. Capacity ramp uses a disposable fixture at 1, 2, 5, 10, 20 and 50 simultaneous executions, stopping before an unsafe or failing tier. Each execution must navigate, interact, assert and capture evidence; merely opening tabs is not sufficient. Report actual peak active contexts/pages, browser process count, CPU, memory, wall time, throughput, errors and timeouts. Never label contexts as independent browser processes or devices.
5. Freeze resource budgets and pass/fail criteria before calibration. A higher tier requires identical expected fixture results with no new crashes/errors/timeouts and resource use within those budgets. Unsupported telemetry or missing evidence keeps the limit at the last validated tier, initially 1. Do not extrapolate 50 from 10 or from a different machine, engine or profile mix. Revalidate before increasing capacity after changes.
6. The pool may reuse engine processes while creating a fresh isolated context per execution. Count process/context/page peaks separately. Chromium-specific condition controls must not leak to other contexts; when isolation requires separate processes, measure that topology. Reduce admission to a previously validated tier on resource pressure; keep queued work and record why. A browser crash is an infrastructure outcome, not a confirmed app bug.
7. Three model testing roles and at most two fix authors remain separate limits. Ten–fifty deterministic scenario/repro executions do not imply ten–fifty autonomous model agents. Every context, including model-driven, crawl, repro and verification contexts, consumes a browser slot. More slots only help when independent work exists. Fix verification is serialized per patch, with bounded internal checks.

P0 records preliminary capability/capacity evidence. A owns `capacity calibrate` and pool enforcement; C owns P11 fixture calibration, operational budgets and the final capacity claim. `capacity.json` records requested, tested, validated and effective limits, machine/engine/mix fingerprint, workload, resource ceilings and any untested tiers. No speedup or reliability number is claimed before measurement.

## Applying adverse conditions

- **Transport:** slow mode must prove bandwidth limitation and added latency on controlled payloads. Delaying a handler alone is not bandwidth throttling. P0 chooses and validates a supported local mechanism for the pinned engine; unavailable or leaky controls make that combination Blocked. Log units and target versus observed transfer/latency separately. No unrecorded cache or service-worker bypass of shaping; use an explicit repeatable cache policy.
- **Offline:** trigger offline/reconnect at the declared action boundary, not an unpredictable wall clock. Record requested duration, actual transition timestamps and observed reconnect. Always restore state on success, failure, cancellation and context close.
- **API:** method, same-origin relative path, request occurrence, trigger, mode, duration/status/body fixture and reset behavior are explicit. A delay eventually returns a response. A timeout holds the selected request past the app's declared deadline, then asserts UI recovery before the runner deadline; an immediate network abort is a different condition. For the initial fixture, target app timeout is 3 seconds, held request 5 seconds; runner action remains 10 seconds. If the app lacks a known timeout/recovery expectation, record unsupported rather than invent one.
- **Isolation:** API injection and server-mutating scenarios run only on an explicitly identified disposable fixture instance with its own seeded, in-memory state. Matching requests are intercepted in that context only; no global proxy mutation and no forwarding mutating requests to real services. Each attempt resets by creating its own fixture instance, not by resetting a developer database. Faults are armed only after setup is ready and are removed before releasing resources.
- **Behavior:** repeated actions must execute at their recorded timings while the app is pending; automation must not silently wait for the first action to complete and serialize away the condition. Record count/interval/navigation trigger and actual request count on controlled fixtures. Assertions cover duplicate side effects and recovery, not merely that a click occurred.
- **Classification:** an intentionally injected HTTP error, offline event or delay is not itself an app bug. FAIL requires a violated expected loading/error/recovery/UI behavior. Inability to apply a profile, a missed injection match or a runner timeout is Blocked/Inconclusive; planned fault evidence is distinct from unexpected errors.

## Evidence, reproduction and verification

Freeze a resolved engine/screen/network/API/user/CPU configuration and its hash for every execution. Include intended versus applied settings, capability gaps, scheduled and fired condition events, request matches, console/page/request errors, screenshots, reproduction steps, fixture identity/reset evidence and observed timings. Avoid storing credentials in request evidence.

The same profile revision, engine and fault trigger are used for triage, both dev repro attempts, clean-HEAD eligibility, patched repro and regression replay. Match requests by relative path/method, not the original dev port; remap to owned baseline/patched fixture instances. Repros of other bugs retain their own profiles. Unsupported restoration or a missing fault prevents Verified. A profile-specific fix need not make all unrelated profiles pass, but required cross-profile regression executions must preserve the defined behavior.

`plan.json` separates logical scenario id from unique execution key (scenario + engine + profile revision). Each planned initial execution yields one findings row and screenshot key, e.g. `FN-01-DB` versus `FN-01-SC`. Metrics count executions, with distinct scenario/profile/engine counts separately; repeat evidence never inflates initial counts. Confirmed defects deduplicate across profile variants while retaining every affected execution reference. Coverage counts distinct routes and explicit executed combinations, never an implied full matrix.

The report states desktop/mobile web under simulated conditions, lists actual engines/profiles, requested and peak concurrency, independently measured process/context counts, settings and exclusions. It does not claim actual Windows/Linux/Android/iOS or iPhone Safari coverage. Controlled fault-injection results and capacity measurements are separate from real MilitarySpend bug counts.

## Ownership and rollout

- A: local engine pool, profile application/capability checks, transport/CPU controls, API injection, event/error capture, measured capacity and resource cleanup. All live browser/condition operations stay behind the runner.
- B: schemas, planned execution keys, profile-aware geometry checks, repro/baseline/verification matching and defect classification. B consumes A's condition controls, never duplicates them in raw Playwright scripts.
- C: profile selection/scheduling in prompts, disposable fixture, manual integration/capacity evidence, tables/report coverage and identical skill copies.
- P13 replaces the Windows stretch with optional local WebKit/Firefox: A engine/capability implementation, C prompt/report integration and recorded smoke runs. B amends schemas only if required, preserving exclusive ownership. Core Chromium P11 must pass first. Missing optional engines do not become Chromium results.

## Technical references

API choices must be checked against the version pinned in P0. Official guidance: [browser engines](https://playwright.dev/docs/browsers), [screen/touch emulation](https://playwright.dev/docs/emulation), [network inspection/mocking](https://playwright.dev/docs/network), [isolated browser contexts](https://playwright.dev/docs/browser-contexts), [parallel worker processes](https://playwright.dev/docs/test-parallel). These sources establish capabilities and terminology, not local capacity for 10–50 executions.
