# P8-B handoff / owner requests

Implemented: `verify/impact.ts`, `impact.test.ts`, `baseline.ts`, `verify.ts`, `verify.test.ts`, `commands/baseline.ts`, `commands/verify.ts`. Only owned paths changed. Unit tests authored, not run. No browser/integration proof claimed.

## A: serial registration

Inside the daemon registry, create one `VerificationGate` from `verify/baseline.ts`. Build shared dependencies `{ runs, sessions, executor, gate }` and one `VerificationCoordinator` from `verify/verify.ts` with those dependencies. Reuse both for the lifetime of this daemon:

- `baseline check` → `createBaselineCheckHandler(deps)` from `commands/baseline.ts`.
- `verify` → `createVerifyHandler(coordinator)` from `commands/verify.ts`.
- `verify record-scenarios` → `createVerifyRecordScenariosHandler(coordinator)` from `commands/verify.ts`.

Do not create independent gates/coordinators per handler or request: the gate serializes baseline work and a whole verification, including the awaiting-scenarios phase. Registered 2026-11-28 (see the Registration log in `teams/team-a/p2-handoff.md`).

## Owner requests: status (2026-11-28 integration)

1. RESOLVED. `worktree create` response now carries optional `dependencies: {status: none|linked|incompatible, linkCount, reason?}` (`WorktreeDependencyStatusSchema`), populated by `commands/worktree.ts` on creation (a repeat call for an existing worktree omits it). P8-B still rejects incompatible dependencies.
2. DEFERRED, fail-closed. Durable checkpoint: baseline and verify must run in one daemon. A restart loses the frozen gate/coordinator; saved `awaiting-scenarios` state is invalidated to Unverified (only that state; a final verdict is never rewritten) and `verify` refuses a missing checkpoint. No contract-owned durable checkpoint exists.
3. DEFERRED, fail-closed. Fixture per-attempt reset for `scenario run` replay on a persistent target: fixture-required replays finalize Unverified ("independent seeded fixture state is unproven"). Consequence seen live: a fixture-required flow (the fixture's flow B, which POSTs) can fail a regression patch but can never help verify a good one. Needs an A-owned per-attempt instance replay interface.
4. RESOLVED. `visual check` takes optional `target` (same shape as `scenario run`); `runVisualChecks` honors targetInstance/baseUrl (default dev); a replay does not touch the dev baseline barrier or `VS/findings.md`. The target is recorded in the step log as `targetInstance` and `transportUrl`; `targetInstanceId` is NOT logged (A's `StepIdentity` has no field). Each geometry step also writes a row to `VS/geometry-evidence.jsonl`, which verify requires (provenance a generic `step`/`scenario run` snapshot cannot forge).
5. DEFERRED. P7 fixture identity: with an explicit base URL P7's fixture reset id is synthesized; P8 proves its own fresh fixture server from A's journal. Needs the real supplied instance identity from P7 when contracts allocate it.
6. RESOLVED. `scenario run` outcomes and `visual check` executions carry `attemptId` (string, null when no attempt started); use it in `verify record-scenarios` replays.

## Impact interface and persistence

`selectImpactedScenarios({ plan, routeMap, changedFiles, ownExecutionKeys, canonicalBaseUrl })` returns `{ requiredExecutionKeys, fallbackReason, impactedScenarios }` using shared input types. Persist `impactedScenarios` in the existing VerifyResult before replay: each row is a required execution key and carries its selection/full-fallback reason.

- Match changed sourceFiles and already-resolved transitive dependencyFiles, plus canonical same-origin open URLs.
- Changed shared/unknown files, incomplete/gapped/truncated discovery, missing memberships or empty mapped impact select every scoped execution. Blocked/untested entries stay required and cannot satisfy verification.
- Explicit own affected execution keys are always included and marked own. An own key missing/outside frozen scope is an input error, not silent scope expansion or omission. Additional profile combinations are not invented.

## Baseline and staleness

`checkBaselines(params, deps)` freezes plan/profile/route/triage/bug/repro identities and baseline evidence. It takes two fresh valid dev repros and two fresh clean-HEAD repros with the same defect signature, expectation, engine, profile revision/hash and declared/applied/fired conditions. Worktree-side attempts run new owned app instances; fixture seeds and actual journal ownership are checked. Source drift is checked before and after, including after cleanup. Dirty-only/unstable/blocked/missing/error evidence stays ineligible. P7's raw result log retains failed attempts even when a mismatching attempt cannot fit the stricter baseline schema.

Baseline JSON carries planHash, reproHash, recordedCommit and sourceFingerprint. The shared gate additionally freezes baseline-file and screenshot/step hashes before any verification. Replacing the baseline after retained fix worktrees exist is refused. Verify rechecks these identities, every authored repro, developer source, clean worktree and the patch (including untracked files); final integrity is checked again after cleanup. No A helper was changed.

## Pending, replay and verdict

`verify` persists required keys/reasons before replay, independently reruns the bug repro and every other authored repro twice per side, then returns `awaiting-scenarios` with owned baseline/patched ports. It never labels pending as Verified. The fix worktree is retained.

The orchestrator must replay every required key on both targets using original profile/setup/actions/checks/triggers/seed, independently of the fix author. Submit the actual attempt IDs via the existing `ReplayRecord` request. P8 checks a complete exact inventory, distinct closed contexts, post-checkpoint timestamps/log position, owned target transport, step sequence, screenshots, viewport, engine/profile, applied user/settings and fired/restored fault evidence. Failed/blocked action evidence is not a valid result. FAIL must retain a known triage signature and the frozen initial assertion/geometry evidence. Other failures must also retain the same failure checks across sides.

Finalization rejects missing/duplicate/blocked/skipped/unstable results, error/error comparisons, changed hashes/evidence, wrong conditions or source drift. It updates bug status and writes the contract VerifyResult. App instances are stopped with `stopAppInstance`, disposable unpatched worktrees removed with `removeDisposableWorktree`; retained fix worktrees are preserved. Cleanup failure makes the result Unverified and leaves outstanding ownership journaled for recovery. A disposable tree is not deleted while its owned process failed to stop safely.

## Validation / limits

`npm run typecheck` passed across all workspaces during implementation. `impact.test.ts` covers direct/transitive imports, shared CSS, unresolved/unknown/empty fallback, canonical URLs, own keys and scope. `verify.test.ts` covers complete comparison checks/pending state, equal script errors, missing/blocked/skipped evidence, unstable identities, changed screenshot bytes/step records, fingerprint invalidation, missing own scenarios and serialization. These tests were **not run**.

No claim yet of failure → patch → pass, browser replay, fixture reset correctness in integration, Visual replay correctness, CI or production. C/P11 owns that proof and owner requests above remain explicit gates.

## Integration review fixes (2026-11-28)
PASS needs `expectationMet === true` for every planned expectation (null fails); visual replays need the plan's setup/actions sequence plus the runner-written geometry marker (agent, target origin, profile hash, viewport width); `invalidateSaved` only touches `awaiting-scenarios` and a Verified verdict is never re-run or downgraded; baseline cleanup skips worktree removal when its instance did not stop; baseline is per-bug fail-safe and always refreshes the gate hashes; baseline attempts get the unique-resetId/shared-seed check; patch integrity is re-checked at replay start.
