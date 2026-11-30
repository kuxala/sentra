# Sentra goal (set 2026-11-30)

## Invocation
- User types only `/sentra` (optionally "test this branch" / a PR number). No other instructions.
- Per-repo settings in `<repo>/.sentra/config.json` (start command, ready ports, extra origins, writes, accounts, login recipe, notes); created once after one confirm.
- Scope automatic: branch != default -> only what changed vs PR base / merge-base.

## Time budgets (excluding the app stack's own boot)
- Rerun, small feature (1-3 flows, cached tests): <= 10 s.
- First run, small feature (authoring needed): <= 30 s.
- Large PR: <= 2 min.
- Every summary shows per-stage time and model time.

## Cost budgets
- Rerun, all pass: 0 model calls.
- First run, small feature: one fast-tier author call per changed feature (diff summary + routes + roles only), < 100k tokens total.
- Strong tier only to fix a confirmed bug.

## How
- `sr go` runs everything in one process; orchestrator only for authoring, unexplained failures or a fix.
- Warm daemon + warm browser. Login once per role, reuse session; no login steps in tests.
- Deterministic triage first (rules + one retry); model only for what rules can't explain.
- Desktop only by default; mobile only if the diff touches responsive/mobile code. Chaos <= 1 test, forms/payments/auth only.
- Screenshots only at checks, last step, failures. Report <= 1 s, single HTML file.

## Honesty
- "Finished · no bugs" only if every planned test ran and passed; else "Incomplete: N of M didn't reach the feature".
- Test errors grey and counted separately, never as app failures.
- Ambiguous targets, missing models, unreachable APIs fail fast before testing with one clear error.

## Safety
- Never commit, push or migrate in the user's repo. Stop only what Sentra started.
- Writes only when config allows (local dev DB). Credentials never in reports or logs.

## Done when
- Kings PR #1653 rerun: <= 10 s, all flows reach the feature, 0 model calls on pass.
- Kings PR first run: <= 30 s, < 100k tokens.
- Demo fixture: planted bug found, fixed, Verified in <= 2 min.
