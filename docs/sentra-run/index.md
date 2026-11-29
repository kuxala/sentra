# Sentra run (`/sentra`) — Technical Implementation

Implementation plan for the `/sentra` verification run: map → test → triage → reproduce → fix → verify → report, driven from a Claude Code session, with a small TypeScript runner that owns browsers, the step log, deterministic checks, app instances and all counting.
Scope = everything in the three PRD parts. Out of scope = Mission Control dashboard, API events, security/performance agents, VMware/OS installations, Android/iOS emulators, real-device coverage, Docker/remote browser infrastructure, model fine-tuning and hosted MCP.
Input (read-only): `docs/features/sentra-run-prd.md`, `docs/features/sentra-find-prd.md`, `docs/features/sentra-fix-verify-prd.md`.

## How to use these docs
- Phase docs live in `teams/team-a/`, `teams/team-b/` and `teams/team-c/`, alongside each team's `index.md`. Global phase numbers are preserved. Shared phases P8/P13 are split into owner-specific documents; no duplicate full-phase copies remain. Each `pN.md` describes only its owner's implementation work. [Team A](teams/team-a/index.md), [Team B](teams/team-b/index.md) and [Team C](teams/team-c/index.md) assign exclusive implementation ownership; P8/P13 are explicitly split by file. Team means one teammate or their agents, not three extra teams.
- No code snippets — phases name files plus the patterns to read first.
- Read the pattern for a governed file type before editing it.
- Plans are hypotheses: if code or a spike result contradicts a phase, stop and report; do not improvise around it.

## Phases & ordering
| Phase | Title | Layer | Depends on | Wave |
|---|---|---|---|---|
| [P0](teams/team-a/p0.md) | Spike: local engines, condition controls, capacity, worktree start | research, no product code | — | 1 |
| [P1](teams/team-b/p1.md) | Run contracts | `packages/contracts` | — | 1 |
| [P2](teams/team-a/p2.md) | Local runner, browser profiles, fault isolation | `apps/runner` | P0, P1 | 2 |
| [P3](teams/team-a/p3.md) | Run lifecycle, capacity calibration, browser-slot scheduler | `apps/runner` | [P2](teams/team-a/p2.md) | 3 |
| [P4](teams/team-a/p4.md) | Concurrent scenario execution, shared steps and evidence | `apps/runner` | [P3](teams/team-a/p3.md) | 4 |
| [P5](teams/team-b/p5.md) | Visual deterministic check | `apps/runner` | [P4](teams/team-a/p4.md) | 5 |
| [P6](teams/team-b/p6.md) | App map: route discovery and crawl | `apps/runner` | [P4](teams/team-a/p4.md) | 5 |
| [P7](teams/team-b/p7.md) | Instrumented repro harness | `apps/runner` | [P4](teams/team-a/p4.md) | 5 |
| P8: [A](teams/team-a/p8.md), [B](teams/team-b/p8.md) | Baseline eligibility, worktree instances and verify | `apps/runner` | P5, P6, P7 | 6 |
| [P9](teams/team-c/p9.md) | Counting: chat tables, metrics, report build | `apps/runner` | P8: [A](teams/team-a/p8.md), [B](teams/team-b/p8.md) | 7 |
| [P10](teams/team-c/p10.md) | `/sentra` skill and agent prompts | `.ai/skills/sentra` | P9; P4–P9 commands frozen | 8 |
| [P11](teams/team-c/p11.md) | Controlled integration and the target app fallback | integration | [P10](teams/team-c/p10.md) | 9 |
| [P12](teams/team-c/p12.md) | Docs: implemented facts and commands | docs | [P11](teams/team-c/p11.md) | 10 |
| P13: [A](teams/team-a/p13.md), [C](teams/team-c/p13.md) | Additional local WebKit/Firefox engines | `apps/runner` | P11 Chromium loop green; capability/capacity proof per engine | 10 (optional) |

Only waves 1 and 5 fan out. P4 owns the shared step executor, screenshot helper and log writer before P5–P7 consume them. P2 creates `commands/registry.ts`; B/C submit registration requirements to A, who alone integrates them serially. `cli.ts` and `server.ts` use generic contract dispatch and are not independently edited by parallel phases. P10 prompt drafts may start earlier, but integration waits for P9. P0 findings are an input gate: a required contract change returns to P1 before downstream work.

## Local demo execution

[Demo profiles and capacity](demo-profiles.md) is the shared settings/evidence specification. Five bundles are desktop baseline, small touch-screen layout, slow connection, selected service failure and impatient user. Normal/slow/offline transport and API delay/timeout/HTTP errors are independent; API manipulation is fixture-only. The app and browsers run headlessly in the background; the HTML report opens afterward.

Run baseline first (in parallel up to the effective slots; the user lifted the one-slot cap on 2026-11-28), then selected profile executions with measured bounded admission. Requested 10–50 simultaneous executions is a capacity target, not an automatic consequence of dropping VMs. P0/P11 ramp 1, 2, 5, 10, 20, 50 on controlled fixtures under declared budgets; record failed/untested tiers and actual process/context/page counts. Keep the three model roles separate from deterministic browser parallelism. No implied full engine × screen × condition matrix.

Freeze engine/profile/settings/trigger hashes in plan, logs, findings and repro artifacts; use them unchanged for triage, clean-HEAD baseline and patched verification. Preserve condition match and fixture-state identity across changed app ports. An injected error is expected input; a demonstrated loading/recovery/UI failure is bug evidence.

## Three-person work allocation

Ownership below takes precedence over a phase mentioning a shared file. Each path has one owner, including later bug fixes. Never edit another teammate's files; send the required interface change or defect to that owner. Phase prerequisites still apply: non-overlapping ownership does not remove dependencies. Existing unrelated work stays untouched.

| Teammate | Work | Exclusive boundaries | Working steps |
|---|---|---|---|
| A | Runtime and isolation | Shared manifests/registry, browser and run infrastructure, worktree/app instances | [Team A](teams/team-a/index.md) |
| B | Contracts, discovery and verification | Contracts, visual/map/repro/verify modules and their command handlers | [Team B](teams/team-b/index.md) |
| C | Orchestration, reporting and delivery proof | Counting/triage/report handlers, skill/prompts, integration fixtures, evidence and final docs | [Team C](teams/team-c/index.md) |

### Handoffs in execution order
1. **Start:** A runs P0 while B prepares P1. C reads the PRDs and prepares report/fixture requirements. Reconcile P0 into B's contracts before product runtime work.
2. **Foundation:** A completes P2 → P3 → P4. B/C may draft within their owned paths against frozen P1, but runtime-dependent work waits for the foundation handoff.
3. **Discovery/repro:** B completes P5–P7 using A's helpers; A serially registers B's commands. C prepares fixture/report cases without claiming later phase completion.
4. **Verification:** A delivers P8 instances and worktree command; B then integrates P8 baseline/verification against them. B alone owns eligibility/verdicts. A registers the remaining commands.
5. **Product flow:** C completes P9 → P10; A registers C's commands. A/B handle only owner-scoped requests/repairs.
6. **Proof/handoff:** C executes P11 and updates P12. C schedules shared test resources; A/B fix defects only in their own files, then C reruns affected integration. P13 is optional: A owns local WebKit/Firefox engine/capability changes; C owns engine selection, profile coverage and integration evidence.

A alone edits root manifests/lockfile, `cli.ts`, `server.ts` and `commands/registry.ts`. B/C submit registrations, never make their own shared-file edits. B alone edits contracts/re-exports; C alone edits skill copies, fixtures and integration log. Any new file not covered by the team docs must be allocated by C in this index before editing.

Allocated by C: `docs/sentra-run/teams/team-b/p1-samples.md` (B), `docs/sentra-run/teams/team-a/p2-handoff.md` (A), `docs/sentra-run/teams/team-b/p6-requests.md` and `docs/sentra-run/teams/team-b/p8-requests.md` (B; P6 and P8-B are executed by the Codex session, which writes its registry/contract requests here for A/B to integrate). No ownership transfers occur implicitly during integration.

## Naming convention
- Feature slug: `sentra-run`. Plan folder: `docs/sentra-run/`.
- New workspace: `apps/runner`, package `@sentra/runner`, CLI binary `sentra-runner`. Runner daemon port 5182 (`PORT` overrides), localhost only.
- Command modules: `apps/runner/src/commands/<command>.ts`. Browser code: `apps/runner/src/browser/`. App instances: `apps/runner/src/instances/`. Counting: `apps/runner/src/counting/`.
- Contracts: new file `packages/contracts/src/run.ts`, re-exported from `packages/contracts/src/index.ts`. Schema names: `BrowserProfileSchema`, `ConditionEventSchema`, `CapacityResultSchema`, `RunConfigSchema`, `RunRecordSchema`, `RunPhaseSchema`, `RunnerLabelSchema`, `StepLogEntrySchema`, `ScenarioPlanSchema`, `TriageResultSchema`, `BaselineResultSchema`, `FindingRowSchema`, `BugNoteSchema`, `SeveritySchema`, `ReproObservationSchema`, `ReproResultSchema`, `VerifyResultSchema`, `RunMetricsSchema`, `RunResourcesSchema`, `RouteMapSchema`, `VisualIssueSchema`, `RunnerRequestSchema`/`RunnerResponseSchema` (discriminated by command).
- Run folder (in the repo under test): `.sentra/runs/<YYYY-MM-DD>-<name>/` with `run.json`, `plan.json`, `plan.md`, `routes.json`, `triage.json`, `baseline.json`, `resources.json`, `capacity.json`, `steps.jsonl`, `conditions.jsonl`, `profiles.json`, `source-manifest.json`, `admission-events.jsonl`, `map/`, `FN/` `CH/` `VS/` (each `findings.md` + screenshots), `bugs/`, `repro/`, `verify/`, `metrics.json`. Report: `.sentra/reports/<run>/`. Lock: `.sentra/run.lock`.
- Scenario prefixes `FN-`, `CH-`, `VS-`. Bug IDs `SN-<n>`.

## Parallel execution (subagent rules)
- **Sequence shared touchpoints first.** P1 contracts, P2 registration, P3 lifecycle and P4 evidence helpers land before wave 5. Never parallelize edits to the same shared file. Follow exclusive team ownership even after a phase completes.
- **One subagent per independent phase or slice.** Independent ready slices may launch together only within their assigned team-owned paths; dependencies and exclusive ownership take priority over fan-out.
- **Split a big phase further.** A phase agent may delegate one sub-agent per slice listed in its doc, in parallel, then integrate. Keep shared-file edits within the phase sequenced.
- **Each subagent prompt includes:** its phase file or slice, the patterns to read, the skill to invoke with its content, the files it owns, input and output paths, success criteria, and the rule "do not reinterpret; report back if ambiguous".
- **Model selection — always explicit** (project `CLAUDE.md` wins): `haiku` read-only exploration only; `sonnet` code generation (default); `opus` cross-layer reasoning, P0 spike analysis, P8 verify logic, P10 prompts, P11 debugging, reviews, test writing.
- **Read the pattern before editing** any governed file.
- **Escalation:** a rejected `sonnet` slice is re-run on `opus` with the feedback quoted verbatim.
- **Never** commit, push, or run destructive git; never touch the target app's working tree except through worktrees and `.sentra/`.
- C verifies the integrated tree with `npm run typecheck` and states exactly what ran. Unit tests are written per phase but run only when the user asks.

## Decisions (locked — do not re-derive)
- `/sentra` (Claude Code session) is the orchestrator; testing, repro-writing and fix agents are Claude subagents. The runner is a deterministic tool they call via Bash; it holds no model calls.
- The runner is a long-lived local daemon (holds browser contexts between steps) plus a thin CLI client. Agents never drive browsers through Playwright MCP — every browser step goes through the runner so the step log, screenshots and labels are guaranteed.
- Browsers run locally and headlessly; pinned Chromium is the core requirement. P13 adds local WebKit/Firefox only after P11 passes. No Docker server, VMware, Windows install or mobile emulator is required. Engine selection is independent from screen, transport/API conditions, user behavior and optional Chromium CPU slowdown.
- Labels include actual engine/version, configured-and-verified viewport/touch and profile revision; diagnostic host OS is not coverage. Use “desktop/mobile web under simulated conditions”. Never claim real Windows/Linux/Android/iOS or iPhone Safari coverage from screen/engine settings.
- Repros are Node modules loaded by a runner-owned harness. They use only its instrumented step interface, never a raw Playwright connection. The harness maps a validated defect-specific observation to exit 0 = expected behavior, 1 = same bug present, other = script error. Unexpected exceptions are errors, never bug evidence. P7 owns the exact module signature, documented before authors use it.
- Before any fix agent starts, P8 establishes the same defect on an unpatched worktree at the recorded commit. Dirty-only bugs stay open and ineligible; dirty/untracked source is never copied. Repros, plan and baseline artifacts are hashed and frozen before fixes; source drift blocks affected verification. Each patch is verified alone, with no claim about patch combinations.
- Initial real target: React Router web apps with browser-local state/read-only same-origin requests. API injection and server mutations are supported only on independently seeded disposable fixtures; shared/developer backends and external services remain unsupported. Worktrees may symlink compatible `node_modules` without installing or writing through the link. Baseline startup failure means ineligible, not a dependency upgrade. Start command takes the port from a `{port}` placeholder or the `PORT` env var; strict port binding must be proven by P0.
- All chat tables, `metrics.json`, and `report.config.json` are produced by runner counting commands from files on disk — never written by a model.
- Visual check is pure DOM geometry in the browser (overflow, clipped text, overlap) — no model.
- Cost per step is recorded only when the caller passes it; never estimated.
- No dashboard or API changes. The target app demo uses real bugs only. A separate controlled fixture proves the full fix loop and regression rejection; its results never enter real-demo counts.
- P13 replaces the Windows-runner stretch with local WebKit/Firefox support after core proof. Unsupported combinations are Blocked/untested, never substituted with Chromium.
- `/sentra` is installed as a personal skill (copied to `~/.claude/skills/sentra`) and locates the runner through `SENTRA_HOME` (default `~/dev/personal/sentra`).

- Scenario plans are structured in `plan.json`; `plan.md` is rendered from it. Coverage uses initial-test successful page loads, never crawl or verification loads. Routes retain source paths, transitive dependencies and mapping confidence; unknown impact falls back to all scoped scenarios.
- Browser contexts are fresh per scenario or repro attempt. Browser network policy is installed centrally, restricts navigation and requests to the target origin (including redirects/popups), blocks service-worker bypasses, and logs denials. Off-origin dependencies and real/shared-backend mutation scenarios are Blocked. Controlled fixture faults/mutations require independent seeded state per attempt and recorded matching/trigger evidence.
- Defaults: 30-minute execution deadline, 2-minute cleanup/report grace, action 10 s, startup/repro 60 s, fix agent 5 min; three testing model roles and two fix authors maximum. Browser slots are separate: requested 1–50, effective one until a workload-compatible measured tier permits more; actual process/context/page peaks stay distinct. P3 owns cancellation, ownership journaling and crash recovery; P10 cancels session subagents when the runner signals stop.
- Verification compares only valid outcomes. Missing/error/blocked/unstable checks cannot yield Verified. Incomplete impact mapping, shared-file changes or empty selection replay all scoped scenarios; claims are limited to recorded checks.
- Architecture decisions are recorded before implementation in `.ai/architecture/README.md`; planned runtime is labeled unimplemented. P12 records proven commands and versions, not new product decisions.

## Unresolved questions
1. P0 must prove the pinned local engine version, per-context bandwidth/latency mechanism, optional CPU scope, strict-port startup and compatible dependencies.
2. Capacity for 10–50 is unmeasured. P0/P11 record observed tiers for the actual machine/workload/profile mix; no increase without matching evidence and declared budgets.
3. WebKit/Firefox profile capabilities and mixed-engine capacity are P13 evidence gates. VMware, Windows/device environments and Docker/remote infrastructure are deferred.

Missing token/cost data remains null. Dirty-only bugs remain report-only; no user commit is required.
