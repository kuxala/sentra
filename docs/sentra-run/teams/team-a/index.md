# Team A — Runtime and isolation

Exclusive owner of the runner foundation, shared browser infrastructure, lifecycle and worktree instances. Follow the original phase acceptance criteria; this allocation defines who edits each file.

## Phase documents
[P0](p0.md), [P2](p2.md), [P3](p3.md), [P4](p4.md), [P8](p8.md), [P13](p13.md). Phase numbers remain global; P8 and P13 contain only this team's owned slice.

## Read first
- [Demo profiles and capacity](../../demo-profiles.md) — five bundles, independent axes, same-profile replay and measured 10–50 target.
- [Implementation index](../../index.md), [Team B](../team-b/index.md), [Team C](../team-c/index.md).
- P0, P2, P3, P4 and the instance slice of P8; patterns listed in those phases.

## Working steps
1. **Prove the environment — P0.** Record pinned local Playwright/Chromium, independent screen/condition capabilities, preliminary capacity tiers, labels, strict-port startup and dependency compatibility in `p0-findings.md`. Send findings to B; do not change B's contracts.
2. **Build the foundation — P2 → P3 → P4.** Wait for B's P1 contracts and reconciled P0 findings. Deliver daemon/client, generic dispatch, browser/context policy, frozen profiles, network/API/CPU controls, condition/error capture, measured slot scheduler, runtime labels, ownership/lock/recovery, source fingerprints, limits and the shared instrumented step executor. Send B/C command and helper signatures, typed sample responses, ownership rules and evidence paths. This is the foundation handoff; consumers must not reimplement these helpers.
3. **Deliver instances — P8 instance slice.** After P5–P7 are complete, implement detached worktrees, strict-port app startup and `worktree create` using B's frozen eligibility artifact. Agree baseline/verify helper inputs with B before either slice starts. A never computes eligibility or verification verdicts. B owns those decisions; A consumes them. Hand over instance create/health/stop and patch-fingerprint behavior before B integrates baseline/verify.
4. **Integrate registrations and repair owned defects.** B/C send module paths and contract command names; A alone edits the registry and generic dispatch. Preserve command ownership. During C's P11 run, accept runtime/cleanup defects and return evidence of the fix to C; do not edit C's run log or B's modules.
5. **Optional P13.** After the Chromium loop passes, add local WebKit/Firefox and capability checks. Recalibrate engine/profile capacity before raising slots. C owns optional engine selection and run evidence; no Windows/VMware/device or remote infrastructure setup.


## Exclusive files
- `docs/sentra-run/teams/team-a/p0-findings.md`.
- Root `package.json` and `package-lock.json` for runner setup/dependencies only.
- `apps/runner/package.json`, `apps/runner/tsconfig.json`, `apps/runner/src/cli.ts`, `apps/runner/src/server.ts`.
- All files and tests under `apps/runner/src/browser/`, `apps/runner/src/run/`, `apps/runner/src/instances/`.
- `apps/runner/src/commands/registry.ts`, `run-init.ts`, `run-end.ts`, `step.ts`, `scenario-run.ts`, `capacity.ts`, `worktree.ts`.

A owns new daemon/session command files if P2 requires them. Any additional shared infrastructure file must be allocated in the index before work begins. Ownership includes later repairs, not just initial creation.

## Done / handoff
- P0, P2–P4 and P8 instance acceptance criteria met; owned resources recoverable and developer-owned services preserved.
- Registry contains B/C registrations without changing their modules; shared APIs documented through contracts and actual sample outputs.
- Run `npm run typecheck` at the foundation handoff and after integrated registrations/repairs; record exact results for C. Unit tests run only if requested.

## Not owned
Contracts, mapping, visual checks, repro modules/harness, baseline/verdict logic, counting/report generation, prompts, integration fixture and final evidence/docs. Request changes from B/C rather than editing their files.

## Unresolved questions
P0 local condition/control facts and measured capacity; optional engine-specific capabilities. No work on unallocated files.
