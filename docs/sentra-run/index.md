# Sentra run (`/sentra`) — Technical Implementation

Implementation plan for the `/sentra` verification run: map → test → triage → reproduce → fix → verify → report, driven from a Claude Code session, with a small TypeScript runner that owns browsers, the step log, deterministic checks, app instances and all counting.
Scope = everything in the three PRD parts. Out of scope = Mission Control dashboard, API events, security/performance agents, macOS/iOS, model fine-tuning, hosted MCP.
Input (read-only): `docs/features/sentra-run-prd.md`, `docs/features/sentra-find-prd.md`, `docs/features/sentra-fix-verify-prd.md`.

## How to use these docs
- Each `pN.md` is a self-contained phase for one subagent (or a lead agent that fans out by slice).
- No code snippets — phases name files plus the patterns to read first.
- Read the pattern for a governed file type before editing it.
- Plans are hypotheses: if code or a spike result contradicts a phase, stop and report; do not improvise around it.

## Phases & ordering
| Phase | Title | Layer | Depends on | Wave |
|---|---|---|---|---|
| P0 | Spike: Docker browser, host reachability, worktree start | research, no product code | — | 1 |
| P1 | Run contracts | `packages/contracts` | — | 1 |
| P2 | Runner scaffold, browser pool, runtime labels | `apps/runner` | P0, P1 | 2 |
| P3 | Run folder, preflight, lock | `apps/runner` | P1 | 2 |
| P4 | Browser step commands and step log | `apps/runner` | P2 | 3 |
| P5 | Visual deterministic check | `apps/runner` | P2 | 3 |
| P6 | App map: route discovery and crawl | `apps/runner` | P2, P3 | 3 |
| P7 | Repro harness | `apps/runner` | P2, P3 | 3 |
| P8 | Worktree app instances and verify | `apps/runner` | P7 | 4 |
| P9 | Counting: chat tables, metrics, report build | `apps/runner` | P3, P7, P8 | 4 |
| P10 | `/sentra` skill and agent prompts | `.ai/skills/sentra` | P4–P9 commands frozen | 4 (prompts can start in wave 3) |
| P11 | End-to-end on MilitarySpend, keep fallback run | integration | P10 | 5 |
| P12 | Docs: architecture decisions, PROJECT.md | docs | P11 | 5 |
| P13 | Stretch: Windows runner | `apps/runner` | P11 green | 6 (only if time) |

Waves 1 and 3 fan out in parallel. P1 merges before any `apps/runner` code. Within wave 3, P4–P7 touch separate command files; only `apps/runner/src/cli.ts` and `apps/runner/src/server.ts` are shared — P2 creates them with a registration pattern so later phases add one line each, and the coordinator merges those lines.

## Naming convention
- Feature slug: `sentra-run`. Plan folder: `docs/sentra-run/`.
- New workspace: `apps/runner`, package `@sentra/runner`, CLI binary `sentra-runner`. Runner daemon port 5182 (`PORT` overrides), localhost only.
- Command modules: `apps/runner/src/commands/<command>.ts`. Browser code: `apps/runner/src/browser/`. App instances: `apps/runner/src/instances/`. Counting: `apps/runner/src/counting/`.
- Contracts: new file `packages/contracts/src/run.ts`, re-exported from `packages/contracts/src/index.ts`. Schema names: `RunConfigSchema`, `RunPhaseSchema`, `RunnerLabelSchema`, `StepLogEntrySchema`, `FindingRowSchema`, `BugNoteSchema`, `SeveritySchema`, `ReproResultSchema`, `VerifyResultSchema`, `RunMetricsSchema`, `RouteMapSchema`, `VisualIssueSchema`, `RunnerRequestSchema`/`RunnerResponseSchema` (discriminated by command).
- Run folder (in the repo under test): `.sentra/runs/<YYYY-MM-DD>-<name>/` with `run.json`, `plan.md`, `routes.json`, `steps.jsonl`, `FN/` `CH/` `VS/` (each `findings.md` + screenshots), `bugs/`, `repro/`, `verify/`, `metrics.json`. Report: `.sentra/reports/<run>/`. Lock: `.sentra/run.lock`.
- Scenario prefixes `FN-`, `CH-`, `VS-`. Bug IDs `SN-<n>`.

## Parallel execution (subagent rules)
- **Sequence shared touchpoints first.** P1 (contracts) and P2's `cli.ts`/`server.ts` registration pattern land before wave 3. Never parallelize edits to the same shared file.
- **One subagent per independent phase or slice.** Independent slices launch as N agents in one message — never sequentially.
- **Split a big phase further.** A phase agent may delegate one sub-agent per slice listed in its doc, in parallel, then integrate. Keep shared-file edits within the phase sequenced.
- **Each subagent prompt includes:** its phase file or slice, the patterns to read, the skill to invoke with its content, the files it owns, input and output paths, success criteria, and the rule "do not reinterpret; report back if ambiguous".
- **Model selection — always explicit** (project `CLAUDE.md` wins): `haiku` read-only exploration only; `sonnet` code generation (default); `opus` cross-layer reasoning, P0 spike analysis, P8 verify logic, P10 prompts, P11 debugging, reviews, test writing.
- **Read the pattern before editing** any governed file.
- **Escalation:** a rejected `sonnet` slice is re-run on `opus` with the feedback quoted verbatim.
- **Never** commit, push, or run destructive git; never touch MilitarySpend's working tree except through worktrees and `.sentra/`.
- Coordinator verifies the integrated tree with `npm run typecheck` and states exactly what ran. Unit tests are written per phase but run only when the user asks.

## Decisions (locked — do not re-derive)
- `/sentra` (Claude Code session) is the orchestrator; testing, repro-writing and fix agents are Claude subagents. The runner is a deterministic tool they call via Bash; it holds no model calls.
- The runner is a long-lived local daemon (holds browser contexts between steps) plus a thin CLI client. Agents never drive browsers through Playwright MCP — every browser step goes through the runner so the step log, screenshots and labels are guaranteed.
- Browsers: Playwright Chromium in the official Playwright Docker image, exposed as a Playwright browser server and connected from the runner. Fallback: local Playwright Chromium when Docker or reachability fails (P0 decides the exact host rewrite). Exact Playwright version is pinned so client and server match.
- Runner labels are read from the live browser (user agent / platform data, browser version, viewport). Never hard-coded. Emulated mobile sizes carry "(emulated)".
- Repro scripts are Node Playwright scripts with a fixed exit-code contract: exit 0 = expected behavior (bug absent), exit 1 = bug present, any other = script error. They take the base URL from an environment variable so the same script runs against the dev app and a worktree instance.
- "Repro failed before" is measured on an unpatched worktree instance at the same commit, not only on the developer's running app (MilitarySpend has uncommitted changes; worktrees start from HEAD). If the before-result on the worktree differs from the dev app, the bug note records it and the bug is Unverified.
- Worktrees get `node_modules` by symlink from the repo under test (no install). Start command takes the port from a `{port}` placeholder or the `PORT` env var.
- All chat tables, `metrics.json`, and `report.config.json` are produced by runner counting commands from files on disk — never written by a model.
- Visual check is pure DOM geometry in the browser (overflow, clipped text, overlap) — no model.
- Cost per step is recorded only when the caller passes it; never estimated.
- No dashboard, no API changes, no planted bugs. Demo target: MilitarySpend, real bugs only.
- Windows runner is P13, attempted only after P11 passes; its absence never blocks a run.
- `/sentra` is installed as a personal skill (copied to `~/.claude/skills/sentra`) and locates the runner through `SENTRA_HOME` (default `~/dev/personal/sentra`).

## Unresolved questions
1. Agent token/cost: Claude Code subagent results may not expose token counts — if not, model cost stays empty (PRD allows). Confirm acceptable for the demo.
2. P0 may show Vite on the host is unreachable from Docker without `--host`; is restarting MilitarySpend's dev server with `--host` acceptable? (Default plan: yes, locally only.)
3. MilitarySpend has ~22 uncommitted files. Fix worktrees start from HEAD, so bugs living only in uncommitted code can't be fixed/verified. Commit (by the user) before the demo, or accept?
4. Windows machine/tunnel for P13 still undecided.
