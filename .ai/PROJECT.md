# Project context

- Purpose: Personal, local-only, headless verification tool driven by Claude Code `/sentra`. Parallel agents test a locally running app, collect evidence, reproduce each issue, propose a fix and verify it. Research numbers: `docs/research/findings.md`.
- Users and critical workflows: One developer points `/sentra` at a local repo and its running app. One run goes find → evidence → reproduce → fix → verify and produces a local HTML report.
- Active profiles: monorepo
- Runtime and package manager: Node 22 or newer, npm workspaces, TypeScript 7.
- Applications/packages: `apps/runner` (`@sentra/runner`: local daemon + CLI, Hono on Node, Playwright 1.65.1, port 5182), `packages/contracts` (Zod 4, run schema), `packages/local-vision` (local vision model bootstrap), `sentra-fidelity` (browser fidelity probes, profiles, scorer), demo fixture app (`.demo/app`, port 5190). See `.ai/architecture/README.md`.
- Database and migration tool: none.
- Authentication and authorization model: none. Out of scope.
- External integrations: `/sentra` orchestration and subagents inside Claude Code; the deterministic runner makes no model calls. Optional local vision model via `packages/local-vision`. No hosted services. Research code and models live outside the repo in `~/dev/personal/sentra-ml/`.
- Local development commands: `npm install`, `npm start` (demo app + runner), `npm test` (demo hand tests), `npm run demo:verify [--two-bugs] [--calibrate] [--slots N]`, `npm run install:skill` (Claude Code and Codex skill + agents), `sentra-runner model import --path <dir>` / `model status`, `verify replay`, `triage retry`
- Validation commands: `npm run typecheck`, `npm run build`
- Deployment path: none. Local runner daemon and local headless Chromium only.
- High-risk or regulated data: Pages and text from the app under test are untrusted input to agents; see `.ai/patterns/ai-systems.md`. Never commit `.env`.
- Known constraints: Real-app runs support browser-local/read-only state; API manipulation/server mutations require isolated seeded disposable fixtures. Coverage: desktop/mobile web under simulated conditions, not actual OS/device coverage. Five profiles: desktop baseline, small touch layout, slow connection, fixture service failure, impatient user. Default execution budget 30 minutes plus 2 minutes cleanup/report. Browser-execution concurrency: requested 1-50. A local run without `requestedBrowserSlots` takes the machine's cached validated tier capped at `DEFAULT_SLOT_CEILING` = 4 (`apps/runner/src/run/capacity.ts`); an explicit `requestedBrowserSlots` can go up to the validated tier; no cached calibration = 1. `demo:verify --calibrate` calibrates up to 4. See `docs/sentra-run/demo-profiles.md`.
- Vision model: `run init` starts the local UI-Venus-1.5-2B (Q4_K_M, llama.cpp b12843) server when the model is cached (`packages/local-vision/src/manifest.ts`); import weights with `model import --path <dir>`, check with `model status`. It grounds clicks and heals targets; Claude judges bugs and writes fixes; the runner makes no Claude calls.
- Compat profiles: `windows-chrome` and `android-chrome` (`apps/runner/src/browser/compat/`), opt-in via `run init` `extraProfiles`. They force stock Chrome (`SENTRA_BROWSER_CHANNEL=chrome`); Windows fonts live in `~/Library/Fonts`; `android-chrome` is accepted on identity and touch only.
- Codex: supported via `.ai/skills/sentra/adapters/codex.md` (`$sentra`, daemon started by the user outside the sandbox).
- Skills: source in `.ai/skills/`, hand-copied to `.claude/skills/` for Claude Code and `~/.claude/skills/sentra`.

## Services

| Service | Port | Health check | Start command |
|---|---|---|---|
| demo app | 5190 | `http://127.0.0.1:5190` | `npm start` |
| runner | 5182 (`PORT` overrides), 127.0.0.1 only | `http://127.0.0.1:5182/health` | `npm start` (or `npm run cli -w @sentra/runner -- daemon start`) |

No seed accounts, tenants or database.

## Runner (`apps/runner`)

Evidence: `docs/sentra-run/teams/team-a/p0-findings.md` (P0), `teams/team-a/p2-handoff.md` (P2-P4, P8-A, registration log), `teams/team-b/p1-samples.md` (P1), `teams/team-b/p6-requests.md` (P6), `apps/runner/src/repro/README.md` (P7).

- Pins: `playwright` exactly `1.65.1`; Chromium 159.0.8154.6 (browsers.json revision 1255), default headless-shell launch mode. Chromium only: `SUPPORTED_ENGINES` is `["chromium"]`; WebKit/Firefox are rejected (P13 skipped).
- One-time browser install: `npm install`, then `npm run install:browsers -w @sentra/runner` (runs `playwright install chromium`).
- CLI: `npm run cli -w @sentra/runner -- <command words> [--key value | --json <object|@file|->]`; bin `sentra-runner`. Exit 0 ok, 1 command answered `ok:false`, 2 usage/transport. `profiles [id]` prints the built-in profiles locally (no daemon); `--profile <built-in id>` on `session open` expands to the frozen profile. `run init` shorthands: `--scope all|a,b`, `--agents`, `--engines`, `--name`.
- Daemon: `daemon start [--port N] [--foreground]`, `daemon stop`, `daemon status`. HTTP `GET /health`, `POST /command`; localhost only.
- Commands registered in `src/commands/registry.ts` (35 registrations): `daemon start|stop|status`, `session open|close`, `run init|phase|end|stop|recover`, `capacity calibrate`, `step`, `scenario run`, `visual check`, `map`, `scenario visited`, `repro run|check`, `worktree create`, `baseline check`, `verify`, `verify record-scenarios`, `verify replay`, `triage retry`, `model status|import`, `plan validate|render|compile`, `fix record`, `triage record`, `agent record`, `table`, `metrics`, `report`. Verification uses a per-run baseline lock and per-bug verify gates.
- P8-B (`baseline check`, `verify`, `verify record-scenarios`) is registered (`docs/sentra-run/teams/team-b/p8-requests.md`, registration log in `team-a/p2-handoff.md`). Observed on the verification fixture smoke (scratch, desktop-baseline): the good patch went FAIL to PASS and was Verified; the regression patch was Unverified (flow B FAIL on the patched side, plus fixture-state-unproven). Deferred limits: baseline and verify must run in one daemon; fixture-required replays finalize Unverified; POST flows without a fixture are Blocked; P7 fixture identity is synthesized.
- `/sentra` skill: installed at `.claude/skills/sentra` and `~/.claude/skills/sentra` per the coordinator (install in progress when this was written; not verified by P12).
- Built-in profile ids (frozen, hashed by `computeProfileHash`): `desktop-baseline`, `mobile-layout`, `slow-connection`, `service-failure`, `impatient-user`. Ownership: A owns profile definitions, application and condition controls (`apps/runner/src/browser/`); B owns the schemas and profile-aware checks; C owns profile selection in prompts, fixtures and report coverage (`docs/sentra-run/demo-profiles.md`).
- Run folder (in the repo under test): `.sentra/runs/<YYYY-MM-DD>-<name>/` (`run.json`, `plan.json`, `routes.json`, `triage.json`, `baseline.json`, `resources.json`, `capacity.json`, `steps.jsonl`, `conditions.jsonl`, `repro/`, `verify/`, `metrics.json`, ...); reports `.sentra/reports/<run>/`; lock `.sentra/run.lock`; fix worktrees `.sentra/worktrees/<runId>/fix-<bugId>` (kept after `run end`).
- Scenario key rule (`packages/contracts/src/run.ts`): `^(FN|CH|VS)-(?:[A-Z][A-Z0-9]{0,3}-)*[A-Z][A-Za-z0-9]*$`; an execution key starts with its scenario id plus `-` (for example `FN-CART` and `FN-CART-DB`). Bug ids `SN-<n>`.
- Runner scripts: `daemon`, `cli`, `install:browsers`, `typecheck`, `test` (`node --import tsx --test`). Unit tests exist for several modules but have not been run.
- P9 report build and browser QA were done on the run-sample fixtures with the runner's Chromium: KPIs matched `metrics`, and the Failed filter and lightbox worked. Not proven: end-to-end integration (P11 dropped) and any real target-app run. Capacity: only P0's preliminary tiers (1, 2, 5, 10, 20 passed on a tiny fixture on one machine; 50 untested).
