# State of Sentra: built, decided, open, contradictory

Snapshot of `sentra-base` @ `f507f1b`, 2026-11-28. Every row cites a file. "Built" means the code exists and was read. Nothing here was run tonight except `npm run typecheck`/`build` (see PR).

## Built

| What | Where | Real or mocked |
|---|---|---|
| Contracts: `RunInput`, `Run`, `StepMetrics`, `RaceEvent` (started/step/finished) | `packages/contracts/src/index.ts` | Real Zod 4 schemas |
| API: `GET /health`, `POST /runs`, `GET /runs/:id`, in-memory | `apps/api/src/app.ts`, `apps/api/src/runs/*` | Real, but no run logic behind it |
| Dashboard: **click race view** (two panes, browser view with click marker, live SSE or replay) | `apps/main-fe/src/App.tsx`, `src/race/*`, `src/components/*` | Live mode real (`VITE_RACE_EVENTS_URL`); default is a **replay of a constructed mock** (see Contradictions #3) |
| Click race runner: Sonnet (CLI) vs local UI-Venus 2B, real clicks on MilitarySpend, SSE server | `ml/step6_click_race/race.py`, `race_server.py`, `locator.py` | Real. Measured runs `ml/runs/click_race_live_v1`, `_v2`, `_20261128_014612` |
| Local locator: `locate(png, instruction) -> point` (MLX in-process or OpenAI-compatible endpoint) | `ml/step6_click_race/locator.py` | Real (MLX). Endpoint path untested vs vLLM |
| Click-grounding eval, 164 held-out targets, 8 arms | `ml/step3_gui_eval/`, `ml/step4_gui_venus/`, `README.md` §1 | Real |
| Quantization eval (bf16 / 8-bit / 4-bit × image scale) | `ml/runs/quant_eval_20261128/` (not in README yet) | Real, n=30. 4-bit @0.5: 23/30, 1.0 s desktop |
| Infra bench + cost model | `ml/step5_infra/`, `ml/infra_report/cost_model.json`, `README.md` §3–4 | Real bench; costs are estimates |
| Security slice (fixture app, catalog, floor/model/locator eval) | `ml/step7_security/` | Real research; ADR 0001 Proposed |
| `/sentra` skill (orchestration prompt only) | `.ai/skills/sentra/SKILL.md` | Prompt. Says cost metrics and self-hosted model are "Not built yet" |
| Report builder | `.ai/skills/qa-run-report/scripts/build_report.py` | Real script |
| Mission Control UI kit mock | `demo/mission-control.html` | Static design file |

**Missing for the demo path:** `apps/runner` (every phase P2–P9 in `docs/sentra-run/`), any contract for finding/repro/verdict/step log, a runner→local-model bridge, a completed `/sentra` run on MilitarySpend, and a fallback run folder.

## Decided

From `.ai/architecture/README.md` Decided, plus `docs/sentra-run/index.md` "Decisions (locked)":
- `/sentra` in Claude Code is the orchestrator. Dashboard and API are optional viewers.
- Local repo + local app only. Fixes go in a `git worktree` and are started on another port.
- Verification is deterministic: the repro fails before and passes after.
- One screenshot per step, no video. `StepMetrics` on every step.
- Visual check is DOM geometry, no model.
- Repro scripts: Node Playwright, exit 0 = bug absent, 1 = bug present, other = error. Base URL from env.
- Demo target MilitarySpend, **no planted bugs** (PRD part 1, "Demo target and fallback"; matches tonight's brief).

## Open (from `.ai/architecture/README.md` → Open)

Model routing in-session · `/sentra` install method · how the dashboard reads a run · contract shapes (finding, evidence, repro, patch, verdict, events, manifest) · app map · model tiers/escalation · storage/events/API error shape · agent runtime package · FE screens / data fetching · Compose layout · metric definitions. Recommendations are in `decisions.md`.

## Contradictions (need resolving, ranked by damage to the pitch)

1. **The plan removes the moat.** `docs/sentra-run/index.md` locks "the runner … holds no model calls", and every click goes through Claude subagents. PRD part 1 lists "click locating with Sentra's own model" under **Later**, and `.ai/skills/sentra/SKILL.md` says "A self-hosted model for browser steps: Not built yet". Meanwhile `.ai/architecture/README.md` Models row decides "Self-hosted small model for browser steps". As planned, the weekend build is a Claude Code wrapper. **Fix:** add a `click` command to the runner backed by the local locator (`decisions.md` D1, ADR 0002).
2. **Planted bugs vs no planted bugs.** `.ai/architecture/README.md` Target app row requires "a manifest of planted bugs that agents never read". PRD part 1 and the locked plan say no planted bugs, and the brief confirms it. The architecture row is stale. **Fix:** amend that row (ADR 0003). Reliability metric becomes "confirmed / flaky / verified", not "found / planted".
3. **Race replay overstates the local model.** `apps/main-fe/src/mocks/race.mock.json` has local 30 clicks finishing at 0.4 s (modelMs 80) vs Sonnet 120 s, and the footer says "Recorded run. Local model timing from an L40S GPU" (`App.tsx`). No recorded 30-case race exists. The real races are 6 cases: v1 local was *slower* (38.4 s vs 37.8 s); v2 local was faster (20.4 s vs 35.7 s) (`ml/step6_click_race/README.md`, `ml/runs/click_race_live_v2/summary.json`). The mock also ignores navigation (~2.3 s/step, measured). **Fix:** replace the mock with `ml/runs/click_race_live_v2/events.jsonl`, or relabel it "Simulated from L40S per-call timing, navigation excluded". A judge who asks will catch this.
4. **"Our fine-tuned model."** README §1: tuning gave +0.0 (8B) / +0.6 (2B). The mocks and labels say "tuned" (`venus2b_ft`) without that context. Fine as a model name, not as a claim.
5. **Speed claim.** README §2 says "15–46× faster clicks than Sonnet". That holds for an L40S (0.08–0.27 s), not for the laptop the demo runs on (4.24 s bf16; 1.0 s at 4-bit/0.5, `ml/runs/quant_eval_20261128/`).
6. **Agent names.** `.ai/skills/sentra/SKILL.md` uses `01/02/03` and `EX-` (exploratory). PRD part 2 uses `FN/CH/VS` and Chaos. The architecture Agents row says "Functional and exploratory". Pick the PRD names (the plan uses them).
7. **Docker.** Architecture Runtime row: "pipeline runs in Docker Compose". The plan uses a Docker Playwright server with a local fallback, and P0 is a Docker spike. For a laptop demo, Docker adds risk with no visible value (`scenarios.md`). Recommend local Playwright, with Docker as a stretch.
8. **Security.** Architecture Agents row: "No security agents". ADR 0001 (Proposed) adds a security pass. Brief option C. Recommendation: keep ADR 0001 Proposed and out of the weekend (`scenarios.md`).
9. **Report path in README.** `README.md` cites `reports/infra_report.html` at the repo root; the file is `ml/reports/infra_report.html`.
10. **Sonnet cost per call varies 18×**: $0.044 (race v1) vs $0.0025 (race v2, likely prompt caching, GUESS). Always quote it as a range.

## MilitarySpend facts relevant to the demo

- Lives at `~/dev/personal/militaryspend`, Vite dev on port 5173 (`ml/step6_click_race/README.md`).
- ~22 uncommitted files. Worktrees start from HEAD, so bugs in uncommitted code can't be fixed or verified (`docs/sentra-run/index.md` Unresolved 3). **Needs a human decision.**
- Cold Vite compiles take ~25 s per route. Pre-warm every route before the demo (`ml/step6_click_race/README.md`).
- Local-model numbers move ~2.5× with machine load. Check `vm.swapusage` and close heavy apps (same file, race v1 notes).
