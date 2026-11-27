# Product scenarios for the weekend

Three options, scored for 3 devs and ~2 build days. No judging criteria were found in the repo, so this assumes equal weight on impact, working demo, technical execution, originality and presentation (**needs a human check**: paste the real criteria into TOMORROW.md if you have them).

Hours are **ESTIMATES** from the phase docs in `docs/sentra-run/` (sizes there) and this team's track record (the race runner and the FE race view were built in ~1 night, per commit `f507f1b` contents).

## A. Find-only (`report-only` mode), local clicks

Map → Functional + Visual agents → triage → repro script that fails → report. No fix, no verify.

- Build: runner scaffold + click/step/screenshot commands + visual check + repro harness + counting + skill ≈ **30–38 dev-hours** (P1–P7, P9, P10 minus P8).
- Demo impact: medium. "It found a bug and proved it" is good, but it stops where judges expect the payoff.
- Risk: low-medium. Real-bug risk is the same for all three (no planted bugs; MilitarySpend may yield only layout bugs).
- Judge appeal: medium. It reads like QA.tech/Momentic: an agent that reports.
- Not-a-wrapper clarity: **medium**. Local clicks and the deterministic visual check show; the deterministic verdict doesn't.

## B. Full loop find → repro → fix → verify (recommended, trimmed)

A, plus a fix agent in a worktree, the app started from the worktree on a free port, and the before/after repro verdict.

- Build: A + P8 (worktree instances + verify) ≈ **40–50 dev-hours** with the cuts below. That fits 3 devs × ~14 h/day × 2 days = ~84 h, leaving a 40% buffer for integration and demo.
- Demo impact: **high**. Red → green on the same script is a moment anyone understands.
- Risk: medium. Worktree start on another port (P0 spike), and finding a real, fixable bug in time.
- Judge appeal: high. Nobody in the competitor table fixes the app and proves it (`positioning.md`).
- Not-a-wrapper clarity: **high**. Local clicks + a deterministic verdict that runs with Wi-Fi off.

## C. Functional + security pass (ADR 0001)

A or B plus the A10/A02 security checks from `ml/step7_security`.

- Build: B + security finding contract + floor checks in the runner + report section ≈ **55–65 dev-hours**. Doesn't fit with buffer.
- Demo impact: medium. MilitarySpend is a static-data Vite app, so it likely has no stack traces or directory listings to find (GUESS). The demo would need the fixture app, and a fixture with injected weaknesses is effectively planted bugs, which breaks the "real bugs" rule.
- Risk: high. Our own data: model 14/46 and 0/26 clean pages vs the regex floor's 42/46 (`ml/step7_security/README.md`). The part that works is a regex, which judges won't see as a moat.
- Judge appeal: security sounds exciting, but it invites "so it's a regex?".
- Not-a-wrapper clarity: low-medium.

## Scores (1–5, higher is better; build hours inverted)

| | Build fit | Demo impact | Tech risk (5 = low) | Judge appeal | Not-a-wrapper | **Total** |
|---|---|---|---|---|---|---|
| A. Find-only | 4 | 3 | 4 | 3 | 3 | 17 |
| **B. Full loop, trimmed** | 3 | **5** | 3 | **5** | **5** | **21** |
| C. + Security | 1 | 3 | 2 | 3 | 2 | 11 |

## Recommendation: B, trimmed. A is the kill-switch fallback.

Reasons: it's the only option where both halves of the moat (local clicks, deterministic verdict) appear on screen. The competitor table has no one closing the loop. And A is a strict subset, so if verify slips we demo A without rework.

**Kill rule:** if `sentra-runner verify` hasn't turned a real repro red → green by **Day 2, 12:00**, freeze at A and use the deck's "verify" slide with the recorded fallback run.

### Cuts from the 14-phase plan (`docs/sentra-run/index.md`)

| Phase | Decision | Substitute |
|---|---|---|
| P0 Docker spike | **Cut Docker part**, keep the worktree-on-port check (30 min) | Local Playwright Chromium; runner label reads the host OS from the live browser |
| P1 Contracts | Keep, trimmed to the shapes the demo writes (spike S1 on this branch) | — |
| P2 Runner scaffold | Keep, **merge with P4**. Add `click` backed by the local locator (D1) | — |
| P3 Run folder/preflight/lock | Keep, skip the lock | One run at a time by convention |
| P4 Step commands + step log | Merged into P2 | — |
| P5 Visual check | Keep: cheap, deterministic, most likely to find real bugs at 390 px | — |
| P6 App map/crawl | **Cut crawl**; read the route list from MilitarySpend's router + a static list | `routes.json` written once |
| P7 Repro harness | Keep | — |
| P8 Worktree + verify | Keep (core of B) | — |
| P9 Counting/report | Keep, minimal: metrics + `qa-run-report` config | — |
| P10 Skill + prompts | Keep, 2 agents (Functional, Visual). **Cut Chaos** | Chaos goes on the roadmap slide |
| P11 E2E + fallback run | Keep, start it **Day 1 evening**, not last | — |
| P12 Docs | Shrink to 1 hour on Day 2 | — |
| P13 Windows runner | **Cut** | Roadmap slide |
| New: step meter in dashboard | Add (FE lane), reads `steps.jsonl` | Static report section if the live feed slips |

Result: 14 phases → 9 build units (`plan/`).
