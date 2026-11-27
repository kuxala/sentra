# TOMORROW

## The goal (one sentence)

**By Sunday's demo, `/sentra` finds a real bug in MilitarySpend, proves it with a failing script, fixes it in a worktree and proves the fix, with every click made by our local 2B model on the laptop, and the verify step still passing with Wi-Fi off.**

Why this goal: it's the only version that shows both real moats on screen, local clicks (~$0 per step) and a script verdict instead of a model's opinion. See [positioning](docs/hackathon/positioning.md) and [scenarios](docs/hackathon/scenarios.md).

## Who does what

| Lane | Owner | Owns |
|---|---|---|
| **Find** (runner + local model) | Dev A | `apps/runner` browser/click/step/visual/map commands, the Python locator server |
| **Fix + Verify** (contracts + repro + worktree) | Dev B | `packages/contracts`, `apps/runner` repro/verify/counting, `.ai/skills/sentra` |
| **Show** (dashboard, report, deck, demo) | Dev C | `apps/main-fe` step meter, report config, `docs/hackathon/deck/`, fallback run, rehearsal |

Owners follow `.ai/architecture/README.md` "Stages and owners". Swap names as you like.

### First 3 tasks per lane

**Dev A, Find**
1. Start the locator server (`ml/step6_click_race/locator_server.py`, spike S2 on this branch) with the 4-bit model at scale 0.5, then `curl` one stored screenshot. Done when it returns a point in <1.5 s.
2. Scaffold `apps/runner` (P2+P4): `open`, `screenshot`, `click "<instruction>"` (calls the locator), and one `steps.jsonl` line per step (shape `StepLogEntry`, `packages/contracts/src/run.ts`).
3. **By 11:00:** a find-only smoke pass on MilitarySpend (visual at 390/1440 + 5 functional flows) to find out whether a real, reproducible bug exists. This decides the demo.

**Dev B, Fix + Verify**
1. Review and merge the spike contracts in `packages/contracts/src/run.ts` (S1). Rename freely, but before noon.
2. Repro harness (P7): `sentra-runner repro run <SN-n> --base-url` → `ReproResult` from the exit code.
3. 30-min check: `git worktree add` on MilitarySpend + `npm run dev -- --port 5190` with symlinked `node_modules`. Then P8 `verify`.

**Dev C, Show**
1. Fix the race mock honesty issue (`state.md` #3): swap in `ml/runs/click_race_live_v2/events.jsonl` or relabel the footer.
2. Step meter view in `apps/main-fe`: reads `steps.jsonl` events (contract `StepLogEntry`) and shows local clicks, $, median ms, and the "if Sonnet" range from measured numbers.
3. Deck: `cd docs/hackathon/deck && npm install && npm run dev`, then rehearse the [demo script](docs/hackathon/demo-script.md) once with the fallback assets.

## Needs a human decision

1. **MilitarySpend's ~22 uncommitted files**: commit them before the demo (so worktrees contain the code being tested), or accept that bugs in uncommitted code can't be fixed/verified?
2. **What the planner sees after each click**: compact text result (recommended, spike S3), the full a11y snapshot (costs tokens, undercuts the pitch), or nothing.
3. **If the smoke pass finds no reproducible functional bug by 11:00**: demo a Visual bug (layout at 390 px, fix in CSS), or switch the target to a real open-source app? Recommendation: Visual bug on MilitarySpend.
4. Judging criteria and submission requirements (video? repo link? time limit?). Not found in the repo.
5. Accept ADRs 0002–0004 (Proposed) in `.ai/architecture/adr/`.

## Links

- [positioning.md](docs/hackathon/positioning.md): moat claims checked against data, competitors, use cases, wow moment
- [state.md](docs/hackathon/state.md): built / decided / open / contradictions
- [scenarios.md](docs/hackathon/scenarios.md): A/B/C scored, cuts from the 14-phase plan
- [decisions.md](docs/hackathon/decisions.md): every Open item with a recommendation
- [demo-script.md](docs/hackathon/demo-script.md): 4-minute beat sheet + fallback
- [plan/](docs/hackathon/plan/index.md): lanes, phases, Day-1 hour by hour
- [spikes.md](docs/hackathon/spikes.md): what was proven tonight
- [qa-prep.md](docs/hackathon/qa-prep.md): 15 hard judge questions
- [deck/](docs/hackathon/deck/): pitch deck (dev-deck)
