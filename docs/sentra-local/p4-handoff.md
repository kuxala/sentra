# P4 handoff: speed

Branch `p4-speed`, cut from `p3-contract` (`a0061a1`). P2 (`p2-timing`) is **not** in this base: no `timings.json`, no metrics `timings` section, no `docs/sentra-local/timings.md`. The numbers below are wall-clock times around `node scripts/demo-verify.mjs`, plus verify spans that the script logs. Move this table into `timings.md` under "P4" once P2 is merged.

## What changed

| Slice | Change | Files |
|---|---|---|
| A | Tiers 1, 2, 4, 6, 8 (`STANDARD_TIERS` = 1,2,4,6,8,10,20,50). The cache key no longer includes requested slots (same as url-speed `262fcb9`). New `findMachineCapacity`: picks the highest validated tier from a fresh cache entry for this machine (hostname, launch mode, fingerprint). If `requestedBrowserSlots` is absent, a local `run init` requests that tier and applies the reused capacity to the scheduler and the pool, never above the validated tier. Public targets ignore the cache. | `run/capacity.ts`, `run/capacity-cache.ts`, `run/preflight.ts`, `run/run-manager.ts` |
| A | `demo-verify --slots N`; `--calibrate` runs a separate calibration on the declared demo fixture (`sentra-demo-shop`, seed from `/__identity`, P0 budgets from `composite/test-command.ts`). Calibration still runs only on a declared fixture. | `scripts/demo-verify.mjs` |
| B | `VerificationGate` is a lock table: one exclusive baseline lock per run, plus one verify lock per run and bug. Verify concurrency limit = `max(1, min(floor(effectiveSlots/2), floor(4/2)))`, where 4 is `DEFAULT_MAX_LIVE_INSTANCES`. Over the limit, orchestrator mode is refused and runner mode waits (FIFO, abortable). The coordinator keeps one pending verification per run and bug. `baseline check` runs its bugs concurrently up to the same limit. | `verify/baseline.ts`, `verify/verify.ts` |
| B | Port race fix: a port is reserved as soon as it is chosen and released on failure. Starts still in flight count toward the live-instance cap. | `instances/app-instance.ts` |
| C | `baseline check` reuses the latest 2 dev `repro check` attempts when they pass the same evidence checks (hash, profile, engine, fixture, steps, no source drift). It returns `reused`. Clean HEAD still runs 2 fresh attempts. | `verify/baseline.ts`, `commands/baseline.ts` |
| C | `config.otherReproAttemptsPerSide` / `escalateOnDisagreement` are honoured for other bugs' repros. The bug's own repro always runs 2 per side. Without a config the default is 2, unchanged (Q7). | `verify/verify.ts` |
| D | `verify` with `replayMode: "runner"` replays every impacted key on both sides concurrently, capped by the scheduler: FN/CH keys through `executeScenario`, VS keys through `runVisualChecks`. FAIL signatures come from the frozen confirmed triage. It then records the replays through the same `record()` path. Scenario attempt counters are shared across `ScenarioRunState` instances, so attempt ids never collide. | `verify/verify.ts`, `commands/verify.ts`, `commands/verify-replay.ts`, `commands/scenario-run.ts` |
| Fixture | Second planted bug, active only with `--seed two-bugs`: the Cable Tray detail price is 2540 instead of 2450. New hand test `FN-CTR` (desktop only; passes with the default seed), patch `good-sn2.diff`, repro `SN-2.mjs`. `demo-verify --two-bugs [--serial]`; `--replay runner\|orchestrator` (default `runner`). | `test-fixtures/demo-shop/*`, `demo/tests/fn-ctr.json`, `scripts/demo-verify/*` |

## Timings (demo:verify, this machine, other agents running concurrently)

| Config | n | Runs (s) | Median (s) | vs before |
|---|---|---|---|---|
| Before: P3 code (`a0061a1`), 1 slot, 25 executions | 3 | 434, 379, 362 | 379 | n/a |
| P4, `--slots 1` (reuse + runner replay), 26 executions | 2 | 372, 368 | 370 | -2% (within noise) |
| P4, cached tier 8 slots, 26 executions | 3 | 269, 271, 268 | 269 | -29% |
| P4 `--calibrate` + cached tier (includes calibration) | 1 | 277 | n/a | calibration costs about 8 s (Estimate: 277 - 269) |

- Verify span per patch (P4): 74.7 / 80.4 / 75.3 / 83.1 s at 1 slot, against 41.4 to 45.7 s at 8 slots (n=6). The orchestrator script used to replay one side after the other and one call per kind. The runner now replays all keys and both sides at once.
- Repro attempts per single-bug run: 10 before, 8 after (`repro/results.jsonl` line count). Baseline replays per bug drop from 4 to 2 (`baseline SN-1 reused dev attempts SN-1-dev-a1, SN-1-dev-a2` in every P4 run).
- The P4 runs include one extra execution (`FN-CTR-DB`), so the comparison is slightly against P4.
- The per-change split is incomplete. Reuse and runner replay were not measured apart at 1 slot. Together they are within noise, and the 8-slot tier is the measured win.

## Two bugs at once (`--two-bugs`, 8 slots, n=1 each)

| Mode | SN-1 | SN-2 | Verify spans | Run wall |
|---|---|---|---|---|
| Concurrent | Verified | Verified | 08:29:49.6 to 08:30:42.1 and 08:29:49.6 to 08:31:10.7; **overlap 52.5 s** | 216 s |
| Serial | Verified | Verified | 47.6 s then 46.5 s; overlap 0 | 230 s |

Concurrent and serial verdicts are identical. Concurrency saves about 13 s of verify time (94.1 s serial against 81.1 s concurrent), because both verifies compete for the same 8 slots.

## Correctness

- `npm run typecheck` passes on `p4-speed`.
- `demo:verify` gave Verified (good) and Unverified (regression) in all 6 P4 runs: 2 at 1 slot, 4 at 8 slots. The Unverified reason is identical to the reason before P4 (FN-GIFT-DB/ML).
- The honesty rules are unchanged. Same profile hash, triggers and seed. Each patch is verified in its own worktree. A missing attempt id gives Unverified.
- The baseline barrier in `scheduler.ts` is untouched.

## Needed from other owners

**P3 / registry owner (`commands/registry.ts`):**
1. Pass the coordinator: `registry.register("verify replay", createVerifyReplayHandler(verificationCoordinator))`. Without it `verify replay` answers not-implemented, while `verify` with `replayMode: "runner"` works.
2. The comment at lines 150-151 ("the gate serializes baseline work and a whole verification") is now wrong. It should read: per-run baseline lock, per-bug verify locks, concurrency limited to `floor(slots/2)` (at most 2).

**P3 / contracts owner (`packages/contracts/src/run.ts`):**
3. `VerifyResultSchema` requires at least 2 attempts per side for other repros. `otherReproAttemptsPerSide: 1` therefore always ends Unverified. Relax it to "1 or 2, the same count on both sides" if Q7 is ever flipped. Not needed today, because Q7 keeps 2.

**P7 (skill `.ai/skills/sentra/**`):**
4. Default slots come from the machine cache. Do not pass `requestedBrowserSlots` unless the user asks. Run `capacity calibrate` only on a declared disposable fixture; `demo-verify --calibrate` shows the pattern.
5. Call `verify` with `replayMode: "runner"`. Delete the orchestrator replay loop (`scenario run` / `visual check` per side, then `verify record-scenarios`).
6. Issue `verify` calls for different bugs in parallel. The runner queues them beyond the limit, so the skill needs no limiting of its own.
7. `baseline check` with every bug id in one call. Read `reused` to see which bugs skipped the fresh dev attempts.

**P8:**
8. Copy the timings table above into `timings.md` "P4". Run 2 `/sentra` runs: not done here, because it needs the orchestrating skill (P7).

## Merge risks

- **P2:** P2 also edits `run-manager.ts`, `scheduler.ts`, `verify/baseline.ts`, `verify/verify.ts`, `repro/run-repro.ts` and `scripts/demo-verify.mjs`. P4 changes `baseline.ts`, `verify.ts` and `demo-verify.mjs` heavily, so expect manual conflict resolution. P2's gate spans should wrap the new per-bug lock acquire/release.
- **P5:** hook into `run-manager.ts`. P4 changed only `run init` capacity setup and `calibrate()`. P5 merges first per index; P6 rebases.
- **P6:** P4 did not touch `pool.ts`, `profiles.ts` or `execution-session.ts`. P4 does call `pool.setSlotLimit` at init with the cached tier. Compat profiles change the profile mix, so the cached capacity (fingerprint includes the profile mix) will not match and the tier falls back to 1 until recalibrated.
- `commands/scenario-run.ts`: attempt counters are now module-level (shared).
- `verify/verify.test.ts`: one gate case was updated to the new API so it typechecks. Not run.
- Known gap: `repro check` overlapping a verify of the same bug can still race on `ReproAttemptState.next` (`run-repro.ts`). Verify serializes per bug; `repro check` is outside that chain.

## url-speed `262fcb9` (read, not checked out)

- 4 live slots for public targets (`publicSlotCap`) and a public read-only calibration workload. Does not apply: local runs only.
- Cache key without `requestedBrowserSlots`. Applies, and was adopted in slice A.
- Everything else is CLI, dashboard or link-checker work, deleted by P1.
