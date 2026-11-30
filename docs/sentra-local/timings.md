# Sentra local: timing and token baseline (P2)

Measured before any optimisation. P4, P5 and P8 compare against this file.

## Header
- Machine: Apple M3, 16 GB RAM
- macOS 26.6.2 (arm64), Node v24.21.0
- Playwright Chromium revision 1255 (headless shell, runner default)
- Chrome stable: 158.0.8127.88 (stock). Fidelity used Chrome for Testing 158.0.8127.89 via `CHROME_PATH` (matches the reference baselines)
- Browser slots in effect: 1
- Commit: 24400ab (branch `p2-timing`, P2 recording code)
- Reference: `main` demo:verify run, same machine, 6:52 total for 2 patches (one earlier run on a loaded daemon; not part of the 3 below)

## demo:verify, 3 runs
Run 1 cold daemon (stopped first), runs 2 and 3 warm. Each run = 2 pipelines (good patch, regression patch). Verdicts in all 3 runs: good = verified, regression = unverified. Numbers are seconds, one column per pipeline in run order (r1 good, r1 reg, r2 good, r2 reg, r3 good, r3 reg).

| Metric (s) | r1 good | r1 reg | r2 good | r2 reg | r3 good | r3 reg | median | range |
|---|---|---|---|---|---|---|---|---|
| phase mapping | 2.8 | 3.2 | 2.9 | 2.7 | 3.0 | 2.7 | 2.8 | 2.7-3.2 |
| phase testing | 38.1 | 33.9 | 33.2 | 33.0 | 34.2 | 36.3 | 34.0 | 33.0-38.1 |
| phase triage | 11.3 | 11.3 | 11.2 | 11.2 | 11.3 | 11.4 | 11.3 | 11.2-11.4 |
| phase reproducing | 3.3 | 2.5 | 2.4 | 2.7 | 2.5 | 2.4 | 2.5 | 2.4-3.3 |
| phase fixing | 8.4 | 6.6 | 6.5 | 7.1 | 7.0 | 6.5 | 6.8 | 6.5-8.4 |
| phase verifying | 81.1 | 80.4 | 73.3 | 79.8 | 74.3 | 82.2 | 80.1 | 73.3-82.2 |
| gate repro-check | 3.3 | 2.5 | 2.4 | 2.7 | 2.5 | 2.4 | 2.5 | 2.4-3.3 |
| gate baseline-check | 8.2 | 6.5 | 6.4 | 7.0 | 6.9 | 6.4 | 6.7 | 6.4-8.2 |
| gate worktree-create | 0.0 | 0.1 | 0.0 | 0.0 | 0.1 | 0.0 | 0.0 | 0.0-0.1 |
| gate verify (to awaiting-scenarios) | 10.9 | 10.2 | 9.7 | 9.8 | 10.3 | 9.5 | 10.0 | 9.5-10.9 |
| gate verify-replay (record call only) | 1.4 | 1.1 | 1.0 | 1.1 | 1.0 | 1.1 | 1.1 | 1.0-1.4 |
| slot wait, summed over admissions | 1083.6 | 1027.0 | 958.1 | 1013.3 | 964.6 | 1049.0 | 1020.1 | 958-1084 |
| wall per pipeline | 203.9 | 187.4 | 180.1 | 191.4 | 186.7 | 197.4 | 189.4 | 180.1-203.9 |

Whole `npm run demo:verify` wall: 372 s, 384 s, 394 s (6:12, 6:24, 6:34). Median 384 s (6:24), range 372-394 s. Cold run (r1) was the slowest only in the good pipeline (+14 s vs warm).

Per bug (SN-1 in every pipeline): browser executions per gate: repro-check 2, baseline-check 4, verify 4, verify-replay 50 (25 impacted keys x 2 sides). Replays: 10 distinct repro attempts logged for SN-1 per pipeline (step-log attempts with a bug id); 50 scenario replays are in the verify-replay count.

Notes on reading the table:
- Slot wait is summed queue time over 100 admissions that queue at once on 1 slot. It measures queue depth, not lost wall time. Max single wait 31.7-36.0 s.
- `preparing` is 0.0 s because the phase entry is stamped after the app health check (existing `run-manager.ts` behaviour); startup time before it is not in any phase.
- The verify gate span ends at `awaiting-scenarios`. The replay execution itself (2 x `scenario run` of 25 keys, 30-37 s each) happens between the `verify` and `verify-replay` spans; it is inside the `verifying` phase but in no gate span.

## /sentra on the demo fixture (fix mode), 2 finished runs
Run from a main session via the Skill tool; subagents were spawned (Agent tool works from here). 1 browser slot, 30 min execution budget. Both runs finished (`finished`, report built). Orchestration was one model session (me) plus subagents, so phase spans include orchestrator latency (waiting on agent notifications, polling sleeps of up to ~3 min). Treat phase wall times as an upper bound; agent spans and gate spans are tighter.

Adaptation (decision 9 of index.md, done here by orchestrator instruction): the mapper pre-authors typed scenarios, so the Functional, Chaos and Visual agents only call `scenario run` / `visual check` and write findings rows; they do not drive steps. Each subagent is still a full model session (it reads its role file, contracts, runner output).

| Metric | run A (`p2-baseline-1b`) | run B (`p2-baseline-2`) |
|---|---|---|
| Executions planned / run | 66 / 66 | 59 / 59 |
| Passed / failed | 64 / 2 | 58 / 1 |
| Confirmed bugs | 2 (SN-1 SAVE10 coupon, SN-2 raw JSON 404) | 1 (SN-1 SAVE10 coupon) |
| Verdicts | SN-1 Verified, SN-2 Verified | SN-1 Verified |
| Wall (init to run end) | 27 min 45 s (08:19:01-08:46:45) | 11 min 15 s (08:47:40-08:58:55) |
| Phase mapping (s) | 134.1 | 184.7 |
| Phase testing (s) | 207.8 | 116.1 |
| Phase triage (s) | 222.7 | 78.4 |
| Phase reproducing (s) | 343.4 | 96.0 |
| Phase fixing (s) | 237.2 | 69.4 |
| Phase verifying (s) | 396.3 | 129.7 |
| Phase reporting (s) | 122.0 | open at metrics time |
| Gate repro-check (n, s, browser execs) | 2, 22.8, 4 | 1, 2.7, 2 |
| Gate baseline-check | 2, 49.0, 8 | 1, 7.2, 4 |
| Gate worktree-create | 2, 0.1, 0 | 1, 0.0, 0 |
| Gate verify | 2, 88.3, 16 | 1, 10.3, 4 |
| Gate verify-replay (record call) | 2, 3.7, 264 | 1, 1.5, 118 |
| Slot wait: admissions / summed s / max s | 374 / 5261 / 59.1 | 203 / 2026 / 46.3 |
| Replays (step-log attempts with a bug id) | 28 (SN-1 14, SN-2 14) | 10 (SN-1) |

The two runs differ in size because the mapper plans a different number of scenarios each time (66 vs 59 executions) and run A found a second real defect (SN-2: unknown URL answers raw JSON 404; the app source shows an intended not-found page). Compare per-bug and per-role numbers, not run totals.

Subagents by role (caller-reported spans; `n` = count; duration = sum of caller-reported spans; tokens = the harness `subagent_tokens` total per Task result, input and output not split, so span token fields stay null):

| Role | Model | Run A n / dur s / tokens | Run B n / dur s / tokens |
|---|---|---|---|
| mapper | sonnet | 1 / 111 / 98,193 | 1 / 82 / 110,809 |
| functional | sonnet | 1 / 85 / 63,555 | 1 / 74 / 67,037 |
| chaos | sonnet | 1 / 66 / 59,939 | 1 / 60 / 62,713 |
| visual | sonnet | 1 / 47 / 59,168 | 1 / 62 / 65,665 |
| triage | sonnet | 2 / 104 / 138,794 | 1 / 59 / 80,577 |
| repro-writer | sonnet | 2 / 310 / 136,361 | 1 / 22 / 68,496 |
| fixer | opus | 2 / 56 / 125,971 | 1 / 26 / 58,612 |
| subagent total | | 11 spans / 681,981 | 7 spans / 513,909 |

Not measured: the orchestrator's own tokens (this session) and cost in USD (harness reports neither). Both stay null.

Events and caveats:
- An earlier first attempt of run A (`p2-baseline-1`, 08:10-08:19) was cancelled after a triage subagent piped `session open` through `tail`, lost the session id and leaked the only browser slot. Its subagents (mapper 104,159, functional 62,677, chaos 60,661, visual 61,336, triage 72,736 tokens = 361,569) are wasted spend and are not in the tables. Skill note for P7: tell triage agents to keep the full `session open` reply; consider an orchestrator-side `session list` or auto-close on agent end.
- The run A visual agent left 13 `-ML` keys BLOCKED by the baseline barrier ("baseline barrier") without resubmitting; I re-ran them by hand (`visual check`, about 15 s). In run B the prompt told it to resubmit and it needed none. Run A testing time includes that manual step.
- Run A chaos tester earlier (first attempt) re-ran keys to the 8-round cap; fixed by prompt in the later runs.
- Both fixer subagents saw demo hints in the worktree (README planted-bug section, `patches/*.diff`): the fixer cost of this fixture is not a blind-fix cost and is likely an under-estimate. Fixer spans are 26-30 s.
- `metrics.json` `timings` section present in both; every completed phase has a non-null exit. Phase `reporting` is open in run B metrics only because `metrics` is taken inside that phase (run A showed 122.0 s because a retried `report` call followed).
- `report` returned `ok:false` once in run A (immediately after `metrics`) and `ok:true` on the next call; cause not investigated.

## Fidelity starting point (this Mac)
Chrome for Testing 158.0.8127.89, `npm run profile -- <os>` then `npm run score`, baseline `reference-baselines/<os>/158.0.8127.89`.

| Category | windows | macos (control) | P1 handoff windows |
|---|---|---|---|
| layout | 262/276 (94.9%) | 275/276 (99.6%) | 262/276 (94.9%) |
| text | 18/24 (75.0%) | 24/24 (100%) | 18/24 (75.0%) |
| input | 28/36 (77.8%) | 35/35 (100%) | 28/36 (77.8%) |
| pixels | 25/26 (96.2%) | 25/26 (96.2%) | 26/26 (100%) |
| identity | 24/24 (100%) | 24/24 (100%) | 24/24 (100%) |
| mismatches | 31 | 3 | n/a |

Layout, text, input, identity match the P1 handoff exactly. Pixels are 1 probe lower than the handoff (25/26 vs 26/26) for both windows and the macos control, so it is a host or OS drift on this Mac, not a profile effect. Stock Chrome here is 158.0.8127.88; the Chrome for Testing 158.0.8127.89 was used so `findBaseline` matches.

## Conclusions
### Top 3 wall-time sinks
1. **Verify replays (demo:verify and /sentra).** demo:verify: ~62-70 s of the 80 s `verifying` phase (2 x `scenario run` of 25 impacted keys, one per side, 1 slot), about 35% of a 189 s pipeline; gate spans see only 11 s. /sentra run A replayed 66 keys x 2 sides x 2 bugs = 264 executions (verify-replay gate 264, verifying phase 396 s); run B 118 executions, 130 s. Verify cost scales with impacted-scenario count x bugs, all on one slot.
2. **Serial testing on one slot.** demo:verify testing phase 34 s for 25 executions; /sentra testing 116-208 s for 59-66 executions (median demo + agent overhead). 374 and 203 admissions queued in runs A and B (max single wait 46-59 s).
3. **Model-agent round trips between runner phases.** In /sentra, mapping (134-185 s), triage (78-223 s) and reproducing (96-343 s) are dominated by subagent start, reading, and the orchestrator waiting, not by the runner: demo:verify does the same phases in 2.8 s, 11.3 s and 2.5 s. Repro-writer for SN-1 took 273 s in run A when two writers contended for the single slot, 22 s alone in run B.

Runner-side baseline-check (6.7 s) and verify gate (10 s) per bug are small by comparison.

### Top 3 token sinks (subagent totals per Task result)
1. **Fixed per-agent overhead.** Every subagent costs 59-110k tokens even when it only calls `scenario run` (functional, chaos, visual: 59-68k each, 3 per run = ~190k of ~510-680k). This is context loading (role file, contracts, skill), not judgement.
2. **Per-bug agents: triage + repro-writer + fixer.** ~58-80k tokens each per bug, ~200k per bug combined (run A 401k for 2 bugs, run B 208k for 1). Scales linearly with confirmed bugs. Fixer uses opus.
3. **Mapper.** 98-111k tokens, one per run, the largest single agent (it reads routes, source and the contract and authors the whole plan).

Total subagent spend per finished run: 514k to 682k tokens (1 to 2 bugs), before the orchestrator's own tokens, which are not reported. demo:verify uses 0 tokens.

P4 targets: verify replay count and slot parallelism. P5 targets: collapse per-agent fixed cost (typed-scenario testers need no model; deterministic triage retry). P8 compares to these numbers.

## P6 fidelity

Measured 2026-11-30 on this Mac (macOS 26.6, arm64). Every score line: Chrome for Testing **158.0.8127.89** (mac-arm64, `CHROME_PATH`, downloaded with `@puppeteer/browsers@2.10.5`), Playwright 1.65.1, headless. Baselines: genuine Windows Chrome 158.0.8127.89. Thresholds unchanged (1 CSS px layout/text, exact input/identity, pixels 1% at YIQ 0.1). Counts are dependent fixture observations, passed/total, not OS equivalence. Coverage wording: simulated Windows/mobile Chrome conditions.

Arms (one change per arm, same probes, same Chrome):
- **stock `windows`**: the old fidelity profile (`profiles/windows.json`), `npm run profile -- windows`.
- **`windows-chrome --via-runner`**: the runner's real compat code (`apps/runner/src/browser/compat/`) through `@sentra/runner/public`. Median of 3 (all 3 identical).
- **`macos` control**: old macOS profile against the macOS baseline (harness sanity on this host).

### Tuning (26-probe main suite, `reference-baselines/windows/158.0.8127.89`, captured with Playwright's `--hide-scrollbars`, so both arms run `--scrollbars hidden`)

| Category | P1/P2 start | stock `windows` (re-run) | `windows-chrome` via runner (x3) | Delta vs start | Target | macOS control |
|---|---|---|---|---|---|---|
| Layout | 262/276 (94.9%) | 262/276 | **266/276 (96.4%)** | +4 | ≥ 266 met | 275/276 |
| Text | 18/24 (75%) | 18/24 | **21/24 (87.5%)** | +3 | ≥ 20 met | 24/24 |
| Input | 28/36 (77.8%) | 28/36 | **35/35 (100%)** | +7 passed, 0 failed | ≥ 34/36 met (see note) | 35/35 |
| Identity | 24/24 (fitted) | 24/24 | 24/24 (values from the genuine baseline) | 0 | 24/24 met | 24/24 |
| Pixels (report only) | 26/26 reported | 25/26 | 25/26 | n/a | report only | 25/26 |

- Input denominator: 35, not 36. With working copy/paste the probe's `events` array has 2 fields instead of an empty-array field; the denominator follows event structure (as in E6). No input observation fails.
- Pixels 25/26 in every arm: the Windows reference has no `input-copy-paste.png` (screenshot-read error), not a rendering result. P1's 26/26 is not reproduced by any arm.
- Introduced mismatches vs stock `windows`: **0**. Fixed: 15 (8 input, Helvetica 2, Segoe UI 5).

### Held-out (17 v2 probes, `probes-heldout/`, never used for tuning)

Baseline: genuine Windows v2 headless reference `repeat-0` (no `--hide-scrollbars`), restricted to the 17 held-out probes; both arms run with scrollbars shown to match that capture. Input and identity are 0/0 there (untested, not passed).

| Category | stock `windows` | `windows-chrome` via runner (x3) | Delta |
|---|---|---|---|
| Layout | 134/154 | **136/154** | +2 |
| Text | 36/48 | **37/48** | +1 |
| Pixels (report only) | 16/17 | 16/17 | 0 |

No held-out regression; 0 introduced, 3 fixed (`text-v2-segoe-ui-16-700` html/body/height). The changes were fixed before any held-out score was produced; nothing was tuned afterwards.

### Remaining misses, classified (windows-chrome)

Tuning (10 layout, 3 text):
- Native form-control geometry (unfixable by configuration): text input 177 vs 153 px (`layout-text-input`, `input-select-all-*`, `input-copy-paste` source/destination: 5 boxes, 1 field), `layout-date` 116.3 vs 124.3 (box + field).
- `system-ui` (unfixable on a macOS host: no `Page.setFontFamilies` key, `@font-face` cannot override the generic, `--system-font-family` ignored on macOS): `text-system-ui` html/body/sample + width/height.
- Segoe UI Emoji vs Apple Color Emoji: `text-emoji` box + width.

Held-out (18 layout, 11 text): `system-ui` x4 probes incl. `text-v2-wrap-latin` (system-ui), `text-v2-default-cursive` (Windows cursive = Comic Sans MS; the fonts axis has no cursive key; observed on held-out, so not acted on), `text-v2-default-monospace` (Consolas absent, Courier New substitute), `layout-v2-select` 169 vs 173 (native control), `text-v2-segoe-ui-16-700` width (Selawik is a substitute).

### Identity surfaces (windows-chrome)

- Page, same-process iframe: UA, `navigator.platform`, client hints match the declared values.
- Dedicated worker: UA and every client hint inherited from the page override; `navigator.platform` stays `MacIntel`. `Target.setAutoAttach` reaches the worker and Chrome accepts the override there, but `navigator.platform` is unchanged, so auto-attach adds nothing and is not used. No JS getters installed. Service workers are blocked by the pool. Shared workers, popups before the override lands: not measured.
- Found in the runner smoke (`openExecutionSession`, stock Chrome 158.0.8127.88): detaching any extra CDP session on the page reset `navigator.platform` to `MacIntel` (UA kept). `compat/input.ts` therefore keeps one input session per page and never detaches; every runner/bridge score above was re-run after that fix (unchanged).

### android-chrome (no Android baseline, index question 3)

Accepted on identity read-back and touch only: UA, `navigator.platform` `Linux armv8l`, client hints (Android, mobile, formFactors Mobile) read back as declared; touch: `maxTouchPoints` 1, `ontouchstart` true, coarse pointer, touch pointer events. Identity values are representative, not device-captured. Real phones usually report more than 1 touch point.

### Reproduce

```bash
export CHROME_PATH="$HOME/.cache/chrome-for-testing/chrome/mac_arm-158.0.8127.89/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
cd sentra-fidelity
npx tsx src/run.ts --profile windows --out runs/stock && npx tsx src/score.ts --run runs/stock
npx tsx src/run.ts --via-runner windows-chrome --scrollbars hidden --out runs/wc && npx tsx src/score.ts --run runs/wc
npx tsx src/run.ts --profile macos --out runs/mac && npx tsx src/score.ts --run runs/mac
# held-out: copy the 17 held-out probes of feat/sentra-fidelity-20261128 (analysis/font-and-capture-experiments/split.json heldOut) into probes-heldout/,
# derive baselines/heldout/windows/158.0.8127.89 from the v2 Windows headless repeat-0 reference (subset, suiteHash over probes-heldout/), then
npx tsx src/run.ts --profile windows --probes probes-heldout --scrollbars shown --baseline baselines/heldout/windows/158.0.8127.89 --out runs/stock-ho
npx tsx src/run.ts --via-runner windows-chrome --probes probes-heldout --baseline baselines/heldout/windows/158.0.8127.89 --out runs/wc-ho
npx tsx src/score.ts --run runs/wc-ho --baseline baselines/heldout/windows/158.0.8127.89
```

Reference baseline screenshots are git-ignored; copy them from the main checkout's `sentra-fidelity/reference-baselines/*/*/screenshots/`. The required fonts must be installed (see `apps/runner/src/browser/compat/fonts/`).

## P4 speed (from `p4-handoff.md`, measured on `p4-speed` before P2 was merged)

| Config | n | Runs (s) | Median (s) | vs before |
|---|---|---|---|---|
| Before: P3 code (`a0061a1`), 1 slot, 25 executions | 3 | 434, 379, 362 | 379 | n/a |
| P4, `--slots 1` (reuse + runner replay), 26 executions | 2 | 372, 368 | 370 | -2% (within noise) |
| P4, cached tier 8 slots, 26 executions | 3 | 269, 271, 268 | 269 | -29% |
| P4 `--calibrate` + cached tier (includes calibration) | 1 | 277 | n/a | calibration about 8 s |

Two bugs (`--two-bugs`, 8 slots, n=1): concurrent 216 s (verify overlap 52.5 s), serial 230 s; both Verified in both modes.

## Integrated (after P2–P6)

Branch `integrate` (P2–P6 + P7-A merged, deferred cross-owner changes applied). Same Mac (Apple M3, 16 GB), 2026-11-30. Local vision server running (started by `run init`, P5). Swap was at 6.5 of 7 GB used before these runs, so this is a loaded host.

### demo:verify (cached tier, 26 executions)
- Calibration (`--calibrate`): first attempt validated only tiers 1, 2 (tier 4 failed: swap grew 392 MiB, budget 256 MiB); second attempt validated 1, 2, 4, 6, 8. That run (calibration + both pipelines) took 262 s. The three runs below reuse the cached 8-slot tier.

| Run | Whole wall (s) | good pipeline (s) | regression pipeline (s) | Verdicts |
|---|---|---|---|---|
| 1 | 244 | 120.3 | 123.8 | Verified / Unverified |
| 2 | 294 | 123.4 | 170.6 | Verified / Unverified |
| 3 | 354 | 153.5 | 199.7 | Verified / Unverified |
| **median** | **294** | 123.4 (pipelines pooled, n=6: 120–200) | | |

vs P2 baseline: whole wall median 384 s → 294 s (-23%); pipeline median 189.4 s → 138 s (pooled median of 6). Runs slowed monotonically (244 → 354 s) on the loaded host; run 1 matches P4's 269 s band, runs 2–3 do not. Unverified reason for the regression patch is unchanged (FN-GIFT-DB/ML).

Per pipeline (run 1, good / reg): phases testing 17.8 / 18.5 s (P2 34.0), triage 4.4 / 4.3 s (P2 11.3), verifying 39.7 / 42.5 s (P2 80.1). Gates: triage-retry 4.4 s (1 exec, run-level), baseline-check 4.0 s (2 execs; P2 6.7 s, 4 execs: dev attempts reused), verify 9.4 s (4 execs), verify-replay 30.3–32.9 s, now including the runner-side replay of 52 executions (P2 measured 1.1 s for the record call only, with ~62–70 s of replay outside any span).

### demo:verify --two-bugs (cached 8 slots, n=1)
SN-1 Verified, SN-2 Verified. Whole wall 233 s (pipeline 231.2 s). Verify spans overlap 65.0 s (SN-1 95.3 s, SN-2 65.0 s). Gates: verify 2x 49.8 s (16 execs), verify-replay 2x 110.4 s (104 execs).

### Fidelity windows-chrome via runner
Chrome for Testing 158.0.8127.89 (`CHROME_PATH`), `--via-runner windows-chrome --scrollbars hidden`, n=1: layout 266/276, text 21/24, input 35/35, identity 24/24, pixels 25/26, 16 mismatches. Identical to P6. (`windows-chrome` `resolvedHash` changed: `formFactors` and font aliases are now part of the hashed profile.)

### Local model
`model status`: server, model, projector artifacts `verified` (weights imported); server `running`.

## P7 skill (harness-neutral core + adapters)

Branch `p7-skill`, 2026-11-30, same Mac. Runner daemon on 5182, demo app on 5190 (started by `run init`), cached 8-slot tier, local vision server started by `run init`. Run started from the Skill tool; that session served the old cached skill text, so the orchestrator followed the new `SKILL.md` read from disk (see notes).

### /sentra in Claude Code (`2026-11-30-p7-cc`, fix mode, n=1)

| Metric | P2 run B (`p2-baseline-2`) | P7 (`p7-cc`) |
|---|---|---|
| Executions planned / run | 59 / 59 | 42 / 42 (28 FN/CH typed + 14 VS) |
| Passed / failed | 58 / 1 | 38 / 4 (all 4 = SN-1 on 2 tests x 2 profiles) |
| Confirmed bugs | 1 (SN-1 SAVE10) | 1 (SN-1 SAVE10) |
| Verdict | SN-1 Verified | SN-1 **Unverified** (runner bug, see below) |
| Wall (init to run end) | 11 min 15 s | **6 min 46 s** (09:45:14-09:52:00), includes ~1.5 min of orchestrator debugging after verify |
| Subagents started | 7 | 5 |
| Subagent tokens | 513,909 | **343,370** (-33%) |

Phases (s): preparing 3.5, mapping 55.7 (two authors in parallel), testing 49.5 (no agents), triage 51.3, reproducing 30.7, fixing 34.0, verifying 89.6 (verify call 61 s; rest is orchestrator time). Gates: triage-retry 6.5 s (4 execs), repro-check 2.7 s, baseline-check 4.3 s (dev attempts reused), verify 10.2 s, verify-replay 51.1 s (84 execs). Slot wait: 152 admissions, 1,667 s summed.

Subagents (Agent-tool total per result; span token fields null because input/output are not split; totals in `agents/tokens.jsonl`):

| Role | Model | n | Span (s) | Tokens | P2 run B tokens |
|---|---|---|---|---|---|
| mapper | - | 0 | - | 0 | 110,809 |
| functional (author) | sonnet | 1 | 47 | 77,747 | 67,037 (runner caller) |
| chaos (author) | sonnet | 1 | 30 | 68,583 | 62,713 (runner caller) |
| visual | - | 0 | - | 0 | 65,665 |
| triage (one agent, 4 keys) | sonnet | 1 | 44 | 71,685 | 80,577 |
| repro-writer | sonnet | 1 | 30 | 64,095 | 68,496 |
| fixer | opus | 1 | 29 | 61,260 | 58,612 |
| total | | 5 | | 343,370 | 513,909 |

Where the saving came from: no mapper (authors write compact hand tests; `plan compile` builds `plan.json`), no visual agent (`add-visual` helper + `visual check`), no tester agents (orchestrator `scenario run`), one triage agent for all retried keys (`triage retry` first). Per-agent fixed cost is still 60-78k: context loading, not judgement.

Findings from this run:
- **Runner bug (not fixed, P7 does not change the runner):** `execute-scenario.ts` stops at a failed expectation in the action phase, including a hand-test `{"expect"}` step (compiled to action kind `check`). `verify.ts` (`expectedCount`) only treats a failed non-`check` action as terminal, so it expects every step after a failed mid-test `check` and answers "incomplete scenario step inventory": Unverified. demo:verify passes only because its FN-CPN fails on the last step. Skill workaround: authors put mid-test checks on the action's `expect` and allow a standalone `{"expect"}` only as the last step.
- Runner CLI replies piped to another process are cut at 64 KiB (`plan validate` reply 130 KB). Skill says to redirect to a file.
- `$SR` as a string variable does not word-split in zsh; the skill now defines a shell function `sr`.

### $sentra in Codex (`2026-11-30-p7-codex`, fix mode, n=1, subagent path)

Command: from `.demo/app`, with the runner daemon started outside Codex: `SENTRA_HOME=... codex exec -s workspace-write -c sandbox_workspace_write.network_access=true --add-dir <repo>/.git --json -o <file> '$sentra app http://127.0.0.1:5190, ... name p7-codex ...'`. `codex-cli 0.172.0`, session model `gpt-6.1-sol` (user config, reasoning low). Completed with no human input.

| Metric | P7 Claude Code (`p7-cc`) | P7 Codex (`p7-codex`) |
|---|---|---|
| Executions run / passed / failed | 42 / 38 / 4 | 42 / 39 / 3 |
| Confirmed bugs | 1 (SN-1 SAVE10) | 1 (SN-1 SAVE10) |
| Verdict | Unverified (runner inventory bug) | **Verified** (its tests did not hit the bug) |
| Wall, run init to run end | 6 min 46 s | 10 min 15 s (09:52:45-10:03:00); `codex exec` total 10 min 43 s |
| Subagents | 5, `claude-code` spans | 5, `codex` spans (functional + chaos in parallel, triage, repro-writer, fixer) |
| Phases (s) | map 55.7, test 49.5, triage 51.3, repro 30.7, fix 34.0, verify 89.6 | map 95.9, test 53.9, triage 83.5, repro 96.6, fix 112.2, verify 95.5, report 72.3 |

Codex tokens (from `scripts/codex-tokens.mjs`, the children's own rollouts; children are forked with the parent's history, so input is mostly cached):

| Role | Model | Input | of which cached | Output |
|---|---|---|---|---|
| sentra_functional | gpt-6.1-sol | 229,317 | 212,352 | 1,687 |
| sentra_chaos | gpt-6.1-sol | 399,929 | 379,776 | 954 |
| sentra_triage | gpt-6.1-sol | 674,044 | 654,976 | 1,970 |
| sentra_repro_writer | gpt-6.1-sol | 926,940 | 908,544 | 1,678 |
| sentra_fixer | gpt-6.1-sol | 559,420 | 464,640 | 586 |
| children total | | 2,789,650 | 2,620,288 (uncached 169,362) | 6,875 |
| orchestrator (`turn.completed`) | gpt-6.1-sol | 4,934,088 | 4,841,856 | 9,194 |

Not comparable to Claude Code totals (different tokenizer, cached-input accounting, forked context). Observed: `sentra_fixer.toml` sets `model = "gpt-6.2-astra"` but the fixer child ran `gpt-6.1-sol`; the strong-tier mapping was not applied in this run (cause not investigated). `--add-dir` for the vision cache was not needed: the daemon outside the sandbox owns browsers, app start, vision server and worktrees.

## Final (P8)

2026-11-30, same Mac (Apple M3, 16 GB, macOS 26.6.2, Node v24.21.0). Runner code at `e962e39` (P1-P7 + verify-inventory/CLI-pipe fix `9436654` + default slot ceiling 4). Browser slots: default path, no `--slots`/`requestedBrowserSlots`; cached validated tier 8 capped at `DEFAULT_SLOT_CEILING = 4` (`apps/runner/src/run/capacity.ts`), `metrics.json` concurrency `requested 4, validated 8, effective 4` in every run. Host loaded: swap 5.6 GB used before the runs, 8.2 GB after demo:verify r3 (other apps running). The demo:verify `capacity:` log line prints the cached record's `effectiveSlots` (8), not the run's; `metrics.json` is authoritative.

### Before / after

| Metric | P2 baseline | Integrated (8 slots) | P7 | **Final P8 (4 slots)** |
|---|---|---|---|---|
| demo:verify whole wall, 3 runs (s) | 372 / 384 / 394, median **384** | 244 / 294 / 354, median 294 | n/a | 247 / 238 / 278, median **247** (-36% vs P2) |
| demo:verify pipeline wall, n=6 (s) | median 189.4 (180-204) | pooled median 138 (120-200) | n/a | median **119.8** (118.8-158.8; 5 of 6 within 118.8-126.4) |
| demo:verify verifying phase (s) | 80.1 | 39.7-42.5 (run 1) | n/a | 41.8-45.3 |
| demo:verify verdicts | Verified / Unverified x3 | Verified / Unverified x3 | n/a | Verified / Unverified x3 |
| --two-bugs whole wall (s), n=1 | n/a | 233 (8 slots) | n/a | 273; SN-1 Verified, SN-2 Verified; verify overlap 51.1 s. Script exit 1: `report` timed out (see notes) |
| /sentra (Claude Code) wall | 11 min 15 s (run B) | n/a | 6 min 46 s | 11 min 17 s raw; ~6.9 min without orchestrator polling (see notes) |
| /sentra subagents / tokens | 7 / 513,909 | n/a | 5 / 343,370 | 5 / **363,666** (-29% vs P2) |
| /sentra verdict | SN-1 Verified | n/a | SN-1 Unverified (inventory bug) | SN-1 **Unverified** (CH-CPNI-DB authoring error, see notes) |
| Fidelity windows-chrome layout | 262/276 (stock windows) | 266/276 | n/a | **266/276** |
| text | 18/24 | 21/24 | n/a | **21/24** |
| input | 28/36 | 35/35 | n/a | **35/35** |
| identity | 24/24 | 24/24 | n/a | **24/24** |
| pixels (report only) | 25/26 | 25/26 | n/a | 25/26 (16 mismatches) |

### demo:verify per pipeline (s)

| Metric | r1 good | r1 reg | r2 good | r2 reg | r3 good | r3 reg |
|---|---|---|---|---|---|---|
| mapping | 3.2 | 2.5 | 2.5 | 2.8 | 2.5 | 2.4 |
| testing | 16.5 | 16.0 | 15.6 | 16.3 | 16.6 | 16.2 |
| triage | 4.2 | 4.2 | 4.2 | 4.2 | 4.2 | 4.1 |
| reproducing | 2.5 | 2.4 | 2.4 | 2.4 | 2.4 | 2.4 |
| fixing | 4.0 | 4.0 | 4.1 | 4.1 | 4.1 | 4.0 |
| verifying | 45.3 | 43.0 | 42.6 | 41.8 | 41.9 | 42.1 |
| gate verify | 10.0 | 9.5 | 9.9 | 9.7 | 9.4 | 9.5 |
| gate verify-replay (52 execs) | 35.3 | 33.5 | 32.7 | 32.2 | 32.4 | 32.6 |
| slot wait summed (101 admissions) | 898.9 | 829.9 | 819.7 | 814.3 | 805.0 | 805.5 |
| pipeline wall | 126.4 | 119.9 | 118.9 | 118.8 | 119.6 | 158.8 |

Replays per bug: 8 repro attempts (P2: 10), baseline-check 2 browser executions (dev attempts reused; P2: 4), verify-replay 52 executions per side pair. Compared with the 8-slot integrated runs, 4 slots removed the run-to-run drift (244 → 354 s there; 238-278 s here, pipelines 119-126 s except r3 regression 158.8 s with swap at 8.2 GB) and is faster at the median.

### /sentra in Claude Code (`2026-11-30-p8-cc`, fix mode, n=1)

Orchestrated from a subagent session reading `.ai/skills/sentra/SKILL.md` from disk; daemon started with `sr daemon start`, app started by `run init`. 13 routes → functional + chaos authors (no mapper). 42 executions (28 FN/CH + 14 VS), 37 passed, 5 failed. Phases (s): preparing 5.1, mapping 81.0, testing 38.5, triage 207.5, reproducing 134.7, fixing 55.4, verifying 74.0, reporting 80.7. Gates: triage-retry 9.0 s (5 execs), repro-check 3 calls (2 inconclusive from the writer's first regexes, then reproduced), baseline-check 4.0 s (dev attempts reused), verify 9.5 s, verify-replay 47.4 s (84 execs).

| Role | Model | n | Span (s) | Tokens | P7 tokens |
|---|---|---|---|---|---|
| functional (author) | sonnet | 1 | 34 | 79,622 | 77,747 |
| chaos (author) | sonnet | 1 | 22 | 71,832 | 68,583 |
| triage | sonnet | 1 | 27 | 80,213 | 71,685 |
| repro-writer | sonnet | 1 | 33 | 69,993 | 64,095 |
| fixer | opus | 1 | 14 | 62,006 | 61,260 |
| total | | 5 | | 363,666 | 343,370 |

Notes:
- **Wall is inflated by the orchestrator, not the runner.** Triage agent ended 10:48:09 but I resumed at 10:50:54 (a 175 s wait loop on `triage.json` that never matched because the agent recorded 4 of 5 keys); repro-writer ended 10:51:32, resumed ~10:53:10. About 4.4 min of the triage and reproducing phases is that polling. Spans are from Agent `duration_ms`.
- **Verdict Unverified, not the inventory bug.** FN-CPN-DB failed mid-scenario at step 6 of 8 on the baseline side and verify accepted it (the P7 inventory bug is fixed in a real run). The reason is `CH-CPNI-DB`: the chaos author expected typed input text (`BOGUS`) as page text, so it FAILs on both sides. Triage classified it as an authoring error and, per `agents/triage.md`, did not record it. Verify requires every non-own FAIL in the impacted set to match a frozen confirmed defect signature, so an unrecorded authoring-error FAIL makes every fix Unverified. Skill/runner gap, not fixed in P8 (no new features): triage needs a way to retire such a key, or the author must fix the test before verify.
- `report` called with `--open false` (headless session).

### demo:verify --two-bugs (4 slots, n=1)
SN-1 Verified (verify span 51.1 s), SN-2 Verified (98.4 s), overlap 51.1 s. Phases: mapping 4.5, testing 31.5, triage 7.8, reproducing 3.7, fixing 4.5, verifying 98.4. Gates: verify 2x 36.4 s total (16 execs), verify-replay 2x 113.0 s (104 execs). Slot wait 170 admissions, 3,518 s summed, max 75.9 s. Whole wall 273 s vs 233 s at 8 slots (integrated). The script then failed with `report-build-failed`: `build_report.py` was killed with no stderr (consistent with the 120 s `cleanupGraceMs` timeout under swap at 8.1 GB); the same command rebuilt the report by hand in 0.5 s. Not root-caused.

### Fidelity windows-chrome via runner
Chrome for Testing 158.0.8127.89 (`CHROME_PATH`), `npx tsx src/run.ts --via-runner windows-chrome --scrollbars hidden`, n=1: layout 266/276, text 21/24, input 35/35, identity 24/24, pixels 25/26, 16 mismatches. Identical to P6 and the integrated run. Remaining misses as classified in "P6 fidelity".

### Not done in P8 (vs `p8.md`)
- `/sentra` 1x in Claude Code only (user instruction); no second Claude Code run and no Codex run. Fidelity `windows-chrome` once (not 3x), no `macos` control re-run, no held-out re-run.

## P9 (walkthroughs, retired tests, orchestrator tokens)

2026-11-30, same Mac, branch `p9-walkthroughs`. Runner daemon on 5182 started by the orchestrator, app on 5190 started by `run init`, default slot ceiling 4. The orchestrator was a long-lived Claude Code subagent (`opus`) that had also built P9, so its context was ~200k tokens per turn (see the cache-read row). Token columns: Agent-tool total per result (comparable with P8's 363,666) and the four-way split from `scripts/claude-tokens.mjs` (deduped `message.usage` from the session transcripts).

### /sentra on the demo fixture

| Metric | P8 (`p8-cc`) | P9 run 1, first run (`p9-r1-2`) | P9 run 2, repeat (`p9-r2`) |
|---|---|---|---|
| Walkthroughs | n/a (functional author) | written: lead + 5 stage docs (74 steps, 10 destructive) | all 7 files `fresh`, reused, **no author started** |
| Executions planned / run | 42 / 42 | 133 / 122 (11 blocked: destructive steps, write denied) | 122 / 122 (10 destructive steps skipped at compile) |
| Passed / failed | 37 / 5 | 107 / 15 | 108 / 14 |
| Confirmed bugs | SN-1 | SN-1 (15 keys) | SN-1 (12 keys) |
| Retired tests | (not recordable; CH-CPNI-DB left unrecorded) | 0 | 2: CH-BADT-DB (deliberate bad test), CH-CPNX-DB (chaos author error) |
| Verdict | SN-1 Unverified | SN-1 **Unverified** (see notes) | SN-1 **Verified** |
| Wall, run init to run end | 11 min 17 s | 19 min 09 s (12:30:51-12:50:00) | 11 min 21 s (12:50:12-13:01:33) |
| Phases (s) | prep 5.1, map 81.0, test 38.5, triage 207.5, repro 134.7, fix 55.4, verify 74.0, report 80.7 | prep 127.5, map 257.6, test 121.6, triage 78.7, repro 46.5, fix 36.5, verify 213.3, report 263.9 | prep 0.3, map 47.9, test 86.5, triage 77.8, repro 36.8, fix 31.2, verify 166.9, report 231.4 |
| Subagents | 5 | 12 (6 walkthrough opus, 2 chaos, triage, repro, fixer) | 4 (chaos, triage, repro, fixer) |
| Subagent tokens (Agent-tool totals) | 363,666 | 1,007,220 | **300,775** (-17% vs P8) |
| Subagent split: input / cache write / cache read / output | 76 / 284,857 / 2,115,342 / 16,093 | 218 / 828,630 / 7,371,754 / 82,825 | 62 / 241,396 / 1,771,126 / 12,218 |
| Orchestrator split: input / cache write / cache read / output | 62 / 39,856 / 8,203,853 / 20,345 (backfilled from the P8 transcript, window 10:45-10:57) | 68 / 41,410 / 13,338,264 / 18,147 | 28 / 13,841 / 5,936,539 / 7,051 |
| Total split | 138 / 324,713 / 10,319,195 / 36,438 | 286 / 870,040 / 20,710,018 / 100,972 | 90 / 255,237 / 7,707,665 / 19,269 |

Run 1 subagents by role (split input / cache write / cache read / output): walkthrough x6 138 / 507,344 / 5,109,362 / 68,430; chaos x2 28 / 136,322 / 779,130 / 5,333; triage 18 / 87,997 / 525,503 / 3,869; repro-writer 20 / 53,867 / 591,593 / 3,573; fixer 14 / 43,100 / 366,166 / 1,620.
Run 2: chaos 16 / 77,151 / 452,475 / 3,278; triage 20 / 70,774 / 636,807 / 4,999; repro-writer 14 / 50,130 / 378,573 / 2,312; fixer 12 / 43,341 / 303,271 / 1,629.

Notes:
- **Run 1 Unverified, root cause fixed before run 2.** Destructive walkthrough steps (place order) compiled and ran; the runner denies the POST without a fixture. Two of them (`FN-ORDR-CPN`, `FN-ORDR-BOTH`) first fail on the SAVE10 total, so triage confirmed them as SN-1 own scenarios. On the patched side they reach Place order, the write is denied, and the replay is BLOCKED, so "own scenario needs FAIL/PASS" fails. Fix (`plan compile`): destructive steps compile only with a declared fixture or writes allowed; otherwise they are `destructive-skipped` and listed. Run 2 used that rule.
- **Run 1 wall is inflated by orchestrator mistakes, not the design:** `run init` returned run id `p9-r1-2` (`p9-r1` existed from an aborted attempt) and the orchestrator first started the lead and chaos authors against the old folder; a second chaos author ran. That cost ~2 min of "preparing" and one extra chaos author (~77k Agent-tool tokens).
- **Report build is now the largest single phase** (231-264 s, reports 99-107 MB): every step screenshot is embedded, and walkthrough runs have ~3x P8's executions. The runner's report timeout was raised to 10 min; the size is not addressed.
- **Retired path:** run 2 added `CH-BADT` (expects typed input `BOGUS` as page text, the P8 `CH-CPNI-DB` mistake) to the chaos tests by hand. Triage recorded it and the chaos author's own `CH-CPNX-DB` as `retired`; verify left both out of the impacted set (120 replayed keys, neither retired key among them) and returned Verified. The final table and report list both with their reasons.
- Aborted attempts before the measured runs (not counted above): `p9-run1` (markdown design, cancelled on the switch to JSON), `p9-first` (runner marked write-denied steps FAIL and held the baseline barrier), `p9-dry` (pipeline shakedown; found the visual replay 60 s slot-wait timeout and the report timeout).
- demo:verify after the P9 runner changes (13:03-13:08): good.diff Verified, regression.diff Unverified (FN-GIFT regression).
