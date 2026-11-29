# Team C — Orchestration, reporting and delivery proof

Exclusive owner of counting, user-facing run orchestration, controlled integration fixtures and final evidence/docs. Integration ownership does not grant ownership of A/B source files.

## Phase documents
[P9](p9.md), [P10](p10.md), [P11](p11.md), [P12](p12.md), [P13](p13.md). Phase numbers remain global; P8 and P13 contain only this team's owned slice.

## Read first
- [Demo profiles and capacity](../../demo-profiles.md) — fixture-only injection, baseline-first scheduling, reporting and local capacity proof.
- [Implementation index](../../index.md), [Team A](../team-a/index.md), [Team B](../team-b/index.md).
- P9–P12 and the engine-selection/report-integration slice of optional P13; patterns listed in those phases.

## Working steps
1. **Prepare after the contract handoff.** Read B's P1 schemas/sample artifacts and A’s P0 local-engine/condition/capacity facts. Draft counting cases, report expectations, prompt flow and fixture requirements within C-owned files. Preparation is not a completed P9/P10/P11 gate; do not assume unfinished command signatures or claim runtime validation.
2. **Implement counting/reporting — P9.** Wait for integrated P8 outputs. Implement strict artifact readers, triage persistence/deduplication/id assignment, seven tables, initial-test metrics and report projection/build. Include flaky/inconclusive, zero-bug, partial-run and per-profile/engine counts; requested versus observed capacity and accurate simulated coverage labels. Send command registration requests to A. Do not change contracts or the existing report-builder skill/template.
3. **Implement orchestration — P10.** Once P4–P9 commands are frozen, implement mapping/testing/triage/repro/fix prompts, baseline-before-fix dispatch, bounded queues, independent verification replay, cancellation and exact runner-generated progress tables. Maintain source, project copy and personal install of the Sentra skill; no other teammate edits those paths.
4. **Prove integration — P11.** Own the controlled API/mutation fixture with independent seeded state and capacity workload/budgets. Prove five profiles, same-profile replay and measured admission; execute repair and regression-rejection cases, then run the target app, check chat/report counts and browser behavior, and preserve fallback evidence. C alone schedules shared integration runs, app ports and fixture edits to prevent competing runs. A/B respond to defects in their owned source files; C records outcomes and reruns affected checks after repair. Disposable fixture patches are C-owned test evidence, never product fixes in the target app's checkout.
5. **Record implemented facts — P12.** Update PROJECT, architecture and README only from evidence. Report exact validation, missing coverage, retained worktrees and unfinished items. Optional P13 WebKit/Firefox selection occurs only after A’s local-engine capability handoff; rerun and record that optional flow without changing browser code.

## Exclusive files
- All files/tests under `apps/runner/src/counting/`.
- `apps/runner/src/commands/triage.ts`, `table.ts`, `metrics.ts`, `report.ts`.
- All fixtures under `apps/runner/test-fixtures/run-sample/` and `apps/runner/test-fixtures/verification-app/`.
- `.ai/skills/sentra/`, `.claude/skills/sentra/`, personal `~/.claude/skills/sentra/` (Sentra skill only).
- `docs/sentra-run/` plan/allocation/evidence documentation, except A-owned `p0-findings.md`; `docs/features/sentra-*-prd.md` only for explicitly requested requirement corrections.
- `.ai/PROJECT.md`, `.ai/architecture/README.md`, root `README.md` for P12 updates only.
- Generated run/report artifacts and `~/dev/personal/sentra-demo-fallback/<run>/` produced by C's scheduled integration runs; no credentials, dependency trees or checkout copies.

C owns integration inputs and run evidence; runtime components write their specified artifacts through commands. This does not let C fabricate or hand-edit successful verification outcomes. A/B provide implementation changes and observations for C to record.

## Done / handoff
- P9–P12 acceptance criteria met with a real fixture repair, rejected regression/error/missing evidence, real demo run and portable fallback.
- Run `npm run typecheck` for the integrated tree and document browser/manual integration outcomes separately. No unit tests unless requested. Root dependency updates go to A; contract updates go to B.
- No leftover owned resources; final report states actual proof limits. Completion requires evidence, not a plausible generated report.

## Not owned
Shared manifests/lockfile, contracts, daemon/registry, browser/run/instance helpers, discovery, repro and baseline/verdict implementation. Send defects to A/B rather than patching across ownership boundaries.

## Unresolved questions
Live-run findings and environment failures are unknown until P11; WebKit/Firefox remain optional until core proof; 10–50 capacity remains unknown until matched measurements.
