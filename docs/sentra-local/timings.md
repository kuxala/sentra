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

## /sentra on the demo fixture (fix mode), 2 runs
Pending, see section at end of file.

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

## Conclusions (wall-time sinks, from demo:verify)
Per pipeline median 189 s.
1. Verify replays: ~62-70 s of the 80 s `verifying` phase (2 x `scenario run` of the 25 impacted keys, one per side, 1 slot) = ~35% of the pipeline. Gate spans see only 11 s of it.
2. Testing phase: 34 s (25 baseline executions serial on 1 slot, two `scenario run` calls of ~16-18 s).
3. Triage retry 11.3 s (one fresh retry, step-by-step through the daemon), then baseline-check 6.7 s and verify gate 10 s (browser executions 4 each, mostly worktree app start and fresh sessions).
Mapping (2.8 s), repro (2.5 s) and worktree (<0.1 s) are negligible.

Token sinks: demo:verify is deterministic, no model calls (tokens 0). See the /sentra section for token sinks.
