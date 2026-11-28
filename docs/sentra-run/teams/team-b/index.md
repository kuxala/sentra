# Team B — Contracts, discovery and verification

Exclusive owner of boundary schemas and the logic that turns browser evidence into reproducible bugs and verification verdicts. Consume A's runtime rather than editing it.

## Phase documents
[P1](p1.md), [P5](p5.md), [P6](p6.md), [P7](p7.md), [P8](p8.md). Phase numbers remain global; P8 contains only this team's owned slice.

## Read first
- [Demo profiles and capacity](../../demo-profiles.md) — scenario execution keys, independent axes and exact-profile repro/verification.
- [Implementation index](../../index.md), [Team A](../team-a/index.md), [Team C](../team-c/index.md).
- P1, P5–P7 and the baseline/verification slices of P8; patterns listed in those phases.

## Working steps
1. **Freeze boundaries — P1.** Work alongside A's P0 research. Cover every command and artifact consumed by all three teams; reconcile P0 results before A starts P2. Give A/C exported schemas, validated example artifacts, command inputs/results, nullable metrics, independent engine/profile/condition/capacity contracts, unique execution keys and pending/terminal semantics. Preserve existing contract exports and concurrent changes. B alone edits schemas thereafter; consumers request amendments.
2. **Build discovery and repro — P5, P6, P7.** Wait for A's completed P4 foundation. Implement deterministic visual checks, route/source discovery, scope/plan validation/rendering, actual-coverage matching and the instrumented repro harness. These are separate modules but remain B's responsibility. Use A’s step executor, scheduler, profile application, contexts, condition/error capture and evidence helpers; never reimplement throttling or fault injection. Send registry requests to A, never edit the registry.
3. **Build eligibility and verdicts — P8 baseline/verification slices.** Agree instance helper signatures with A; wait for A's instance handoff before integration. Implement baseline evidence/frozen hashes, eligibility, impacted-check inventory, before/after orchestration and conservative verdicts, preserving engine/profile/trigger identity and independently seeded fixture state across ports. A implements `worktree create` consuming B's eligibility artifact; B does not edit its handler. Return pending verification ports/required keys for C's orchestrator and validate complete replay evidence on finalization.
4. **Freeze behavior for C.** Deliver representative valid, invalid, pending, ineligible and incomplete artifacts, reproducible command sequences and required replay semantics. Resolve mapping/repro/verdict defects found during C's P11 run in B-owned files only. Send change details to C for the log.

## Exclusive files
- `docs/sentra-run/teams/team-b/p1-samples.md` (sample artifacts for downstream phases; allocated by C).
- `packages/contracts/src/run.ts`, `packages/contracts/src/run.test.ts`; runner re-exports in `packages/contracts/src/index.ts` (preserve all other content).
- All files and tests under `apps/runner/src/visual/`, `apps/runner/src/map/`, `apps/runner/src/repro/`, `apps/runner/src/verify/`.
- `apps/runner/src/commands/visual.ts`, `map.ts`, `plan.ts`, `repro.ts`, `baseline.ts`, `verify.ts`.

A owns all dependency manifests, the registry and shared runtime/helpers. C owns checked-in integration/report fixtures; B may provide fixture requirements and sample values, not edit those files. Later schema changes remain B-owned and require affected A/C consumers to be rechecked.

## Done / handoff
- P1, P5–P7 and P8 baseline/verdict acceptance criteria met, with rejection of missing/error checks and conservative impact selection.
- All commands registered by A and callable using the agreed contracts; no raw-browser bypass in repros.
- Run `npm run typecheck` after contracts and the integrated verification handoff; send exact outcomes to C. Unit tests run only if requested. P11 real-browser proof is executed and recorded by C; do not claim it from static checks.

## Not owned
Daemon/client/registry, browser pool/step infrastructure, run lifecycle, worktree/process helpers, counting/report generation, prompts, integration fixture and final evidence/docs. Request changes from A/C.

## Unresolved questions
P0-dependent contract details until research finishes. Report any newly unsupported routing or state requirement rather than broadening scope silently.
