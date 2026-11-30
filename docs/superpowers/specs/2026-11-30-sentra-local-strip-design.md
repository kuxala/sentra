# Sentra: strip to a personal, local-only tool

## Intent
Sentra was shaped for hackathon judges (cloud, dashboard, pricing, npm CLI with its own AI). It is now a personal tool: Claude Code drives it via the `/sentra` skill, everything runs locally and headless, and the report is the only output. Delete everything that exists for other users.

## Goals
- One path: `/sentra` skill → `apps/runner` (headless Playwright) → HTML report.
- Repo contains only code on that path, plus fidelity and the demo fixture.
- `npm run demo:verify` still gives Verified / Unverified on the planted-bug fixture after the strip.

## Non-goals (later, separate specs)
- Speed work (parallel slots, parallel bug gates), local untuned model for clicks, fidelity compatibility layer (see Fidelity).
- Rust rewrite (rejected: bottleneck is browser/network/model time, not JS).

## Anti-goals
- Breaking the local run or report while deleting.
- Deleting fidelity experiment branches before the compatibility-layer spec has read them.

## Approaches
- **A. Keep TypeScript, delete non-local code (picked).** Runner already works; days, low risk.
- B. Rust orchestrator + Node Playwright sidecar: same speed, weeks, two languages.
- C. Full Rust over CDP: no official Playwright for Rust, fidelity harness must be ported, weeks–month.

## Delete
- `apps/api`, `apps/main-fe` (dashboard), `apps/cloud` (hosted service).
- `apps/cli` entirely: the skill calls the runner directly; the CLI's own AI (`qa/`, DeepSeek via model-provider), `ci-run`, `comment-run`, `github/`, `cloud/`, npm packaging are product-only. Builder must first confirm public-URL mode lives in the runner (commits d3e10ff, 67f5e2a) and move any runner-needed piece the CLI owns.
- `packages/model-provider`; `packages/contracts/src/{cloud,dashboard}.ts` and their exports.
- `docs/sentra-cloud/`, cloud/pricing PRDs in `docs/features/`, `.github/workflows/cli-package.yml`, Vercel/deploy config, dashboard parts of `scripts/start.mjs`.
- Committed run artifacts (`.demo/**/.sentra/reports`), `sentra-fidelity/analysis/local-operations/raw/tmp/daemon-repo`.
- Tag `pre-strip-2026-11-30` before deleting so the dashboard is recoverable.

## Move out of repo
- `ml/` (research + weights, ~10.6k files) → `~/dev/personal/sentra-ml/` (keep `packages/local-vision`, which is runtime).

## Keep
- `apps/runner`, `packages/contracts` (run schema), `packages/local-vision`, `sentra-fidelity/`, demo fixture, `docs/research/findings.md`, skill at `~/.claude/skills/sentra`.

## Fidelity
- Results are not kept: delete `sentra-fidelity/reports/`, `sentra-fidelity/analysis/`, `.github/workflows/baseline.yml`; do not merge the experiment branches.
- Keep only the probes + scorer (`sentra-fidelity/src`, probe pages) as the acceptance check for the next spec.
- Next spec (separate): implement the compatibility layer in the runner so a run on macOS reproduces Windows/mobile Chrome (UA, client hints, fonts, input) and close the measured gaps (text 75%, input 78%). Builder of that spec reads the experiment branches for what was learned before they are deleted.

## Housekeeping
- Working tree: README conflict from a stash pop (stash@{0}). Resolution: keep stashed `docs/assets/*` and `docs/research/findings.md`; README is rewritten after the strip for personal use, so the conflict is dropped. Drop the stash after.
- Delete local branches already merged into main (75 of 84) and stale worktree dirs (`sentra-review`, `sentra-wt`, `sentra-run`, `sentra-cleanup`, `sentra-merge`, `sentra-test-cloud`, `sentra-fidelity-experiments`, `sentra-font-exp`, `sentra-windows-layout`) after checking none hold unmerged commits.
- Update the skill and `AGENTS.md`/`CLAUDE.md` to drop references to removed parts.

## Acceptance
- `npm install && npm run typecheck` pass; no imports of deleted packages (`rg '@sentra/(api|cloud|model-provider)'` empty).
- `npm run demo:verify` gives Verified + Unverified as before.
- `/sentra` against the demo fixture produces the HTML report.
- Repo: own private GitHub repo `kuxala/sentra` is `origin`; the shared `takoshonia/Breakpoint` remote is removed and ignored. Commits and pushes to `kuxala/sentra` are allowed.

## Left to the builder
- Exact file-level cleanup inside runner of dead cloud/dashboard hooks.
- Merge conflict resolution in fidelity branches.
