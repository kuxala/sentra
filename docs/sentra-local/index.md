# Sentra local: strip, measure, speed, cheap, fidelity, Codex · Technical Implementation

This plan turns Sentra into a personal, local-only tool. Changes are measured first, and then made faster and cheaper, more faithful to Windows and mobile Chrome, and usable from Codex as well as Claude Code.
Scope: strip, timing baseline, speed, local vision model plus token cuts, fidelity compatibility layer, agent-agnostic skill with Codex adapter.
Out of scope: Rust rewrite, dashboard, cloud, hosting, npm packaging, fine-tuning any model, real OS/device coverage claims.
Input (read-only): `docs/superpowers/specs/2026-11-30-sentra-local-strip-design.md`.

## How to use these docs
- Each `pN.md` is a self-contained phase for one subagent (or one coordinator that fans out per slice).
- The docs contain no code. Each phase names its files and the patterns to read first.
- Before editing a governed file type, read its pattern.
- All file:line references were taken on `main` at `5601fcc`. Re-check them before editing. Plans are hypotheses, and code overrides them.

## Phases & ordering

| Phase | Title | Layer | Depends on | Parallel with |
|---|---|---|---|---|
| P1 | Strip to local-only | repo-wide (delete, move, docs) | none | none (foundational) |
| P2 | Timing and token baseline | contracts timing slice, runner recording, skill hooks, measured runs | P1 | none (measure before optimising) |
| P3 | Shared contract for optimisation | `packages/contracts` plus runner registry stubs | P2 | none (shared files) |
| P4 | Speed: parallel slots, per-bug gates, fewer replays | `apps/runner` (run, verify, repro, commands) | P3 | P5, P6, P7-A |
| P5 | Cheap: local vision lifecycle, deterministic triage, token cuts | `apps/runner` (vision, triage), `packages/local-vision` | P3 | P4, P6, P7-A |
| P6 | Fidelity compatibility layer | `apps/runner/src/browser`, `sentra-fidelity` | P3 | P4, P5, P7-A |
| P7 | Agent-agnostic skill plus Codex adapter | `.ai/skills/sentra`, installs | P7-A: P3; P7-B/C: P4 and P5 merged | P7-A with P4–P6 |
| P8 | Final measurement, docs, branch cleanup | repo-wide | P4–P7 | none |
| P9 | Walkthroughs, retired tests, orchestrator tokens | contracts, then runner + `.ai/skills/sentra` | P8 | none |

Waves:
- Wave 1: P1 (strip). Merge. Tag already exists (`pre-strip-2026-11-30`).
- Wave 2: P2 (measure). Merge. Baseline numbers are recorded in `docs/sentra-local/timings.md`.
- Wave 3: P3 (contract and registry stubs). Merge.
- Wave 4, in parallel: P4, P5, P6, P7 slice A (Codex capability probe). Shared runner files are owned as in the table below.
- Wave 5: P7 slices B and C (skill core plus adapters, including the orchestration changes from P4 and P5).
- Wave 6: P8.
- Wave 7: P9 (slices A, B1, B2 in parallel on fixed contract shapes; C verifies).

Ownership of shared runner files during Wave 4:

| File | Owner | Others |
|---|---|---|
| `apps/runner/src/commands/registry.ts` | P3 only (stubs) | P4, P5 and P6 fill handler files and do not edit the registry |
| `packages/contracts/src/run.ts` | P3 only | P4, P5 and P6 report needed changes back and do not edit it |
| `apps/runner/src/run/run-manager.ts` | P4 | P5 and P6 need a hook here: P5 merges first, P6 rebases |
| `apps/runner/src/browser/execute-step.ts` | P5 (vision path) | P6 edits only the keyboard dispatch, sequenced after P5 |
| `apps/runner/src/browser/pool.ts`, `profiles.ts`, `execution-session.ts` | P6 | P4 reads only |
| `.ai/skills/sentra/**` | P7 | P4 and P5 list skill changes in their handoff and do not edit the skill |

## Naming convention
- Feature slug: `sentra-local`. Plan folder: `docs/sentra-local/`.
- Timing artifacts: run folder file `timings.json`, contract `RunTimingsSchema`, command `agent record` (subagent span), metrics section `timings`.
- Measurement log (created at execution time): `docs/sentra-local/timings.md`. P8 copies its final table into `docs/research/findings.md`.
- New built-in profile ids: `windows-chrome`, `android-chrome`. The compatibility module folder is `apps/runner/src/browser/compat/`.
- New runner commands (P3 contract, then filled by P4/P5): `verify replay`, `triage retry`, `model status`, `model import`. The `verify` and `baseline check` request gains fields; no new verb.
- Runner vision folder: `apps/runner/src/vision/` (moved from `apps/cli/src/vision`).
- Skill layout: `.ai/skills/sentra/SKILL.md` (harness-neutral core), `.ai/skills/sentra/agents/*.md` (role prompts), `.ai/skills/sentra/adapters/claude-code.md`, `.ai/skills/sentra/adapters/codex.md`, `.ai/skills/sentra/agents/openai.yaml` (Codex metadata, optional).
- ML research home: `~/dev/personal/sentra-ml/`.

## Parallel execution (subagent rules)

Project rules in `AGENTS.md` (Subagent Delegation) and `CLAUDE.md` win where they differ.

- **Sequence shared touchpoints first.** P1, P2 and P3 run alone and merge before Wave 4 fans out. Never parallelize edits to the same shared file (see the ownership table above).
- **One subagent per independent phase or slice.** N independent slices are launched as N agents in one message, never one after another.
- **Split big phases further.** A phase is not capped at one agent. Its coordinator delegates one sub-agent per slice listed under "Files", in parallel, then integrates. Shared-file edits inside a phase stay sequenced.
- **Each subagent prompt includes:** its phase file or slice, the patterns to read, the skill to invoke, input and output paths, the files it owns, success criteria, and the rule "do not reinterpret; report back if ambiguous". No subagent works without its matching skill.
- **Model selection is always explicit.**
  - Fast (`haiku`): read-only exploration only.
  - Default (`sonnet`): code generation, deletes, refactors, doc edits.
  - Strong (`opus`): cross-layer reasoning (P3, P4 gate redesign, P6 compat design), debugging with no root cause, review.
  - In Codex, map the tiers per `adapters/codex.md` once P7 lands.
- **Read the pattern before editing** any governed file. Every phase names its patterns under "Read first".
- **Escalation:** a thin or wrong default-tier slice is re-run on the strong tier, with the feedback quoted verbatim.
- **No unit-test writing** (user preference). Verify with typecheck, `rg` checks and real runs as each phase states.
- **Git:** one branch per phase (`sentra-local/pN`), or per slice (`sentra-local/pN-x`) when slices run in parallel worktrees. Use specific `git add <file>`. Commits and pushes to `origin` (`kuxala/sentra`) are allowed. Never force-push.

## Decisions (locked: do not re-derive)
- Stay TypeScript. The Rust rewrite is rejected: the bottleneck is browser, network and model time, not JS.
- Delete `apps/cli` entirely, after moving the pieces the runner needs (the vision bootstrap; see P1 slice A). Also delete `apps/api`, `apps/main-fe`, `apps/cloud`, `packages/model-provider`, the cloud and dashboard contracts, `docs/sentra-cloud`, the cloud/pricing PRDs, the `cli-package` and `baseline` workflows, deploy config and committed run artifacts.
- Move `ml/` to `~/dev/personal/sentra-ml/`.
- Keep the runner, the contracts run schema, `packages/local-vision`, `sentra-fidelity` src plus probes plus `reference-baselines` plus profiles, the demo fixture, and the `qa-run-report` python report.
- Headless always. No dashboard. Local only. Personal use: no hackathon, three-developer or pricing framing in docs.
- Keep `feat/sentra-fidelity-20261128`, `feat/windows-layout-20261128`, `feat/font-capture-experiments` and their worktrees until P6 has read them. Delete other merged branches and stale worktree dirs only after verifying they hold no unmerged commits and no uncommitted changes.
- Commits and pushes to `kuxala/sentra` are allowed. `takoshonia/Breakpoint` is ignored; it is already absent from `git remote -v`.
- Verification per phase: no unit-test writing. Use `npm run typecheck`, `rg` checks for dangling references, `npm run demo:verify` giving Verified plus Unverified, `/sentra` on the demo fixture producing the HTML report, fidelity scorer numbers, and recorded timings.
- The local vision model is untuned and off-the-shelf: UI-Venus-1.5-2B, Q4_K_M GGUF on llama.cpp b12843, per `packages/local-vision/src/manifest.ts`. No fine-tuning. Claude judges bugs and writes fixes. The local model only grounds clicks and heals targets.
- Discovery findings that bind phases:
  - `packages/contracts/src/cli.ts` and `model.ts` import from `cloud.ts`, and nothing kept uses them. Both are deleted with `cloud.ts` and `dashboard.ts`, and `index.ts` loses four re-exports.
  - The runner has no imports from deleted packages. `@sentra/runner/public` and `./test-command` exports are consumed only by `apps/cli`.
  - Public-URL enforcement (commits `d3e10ff`, `67f5e2a`) already lives in the runner and contracts. The CLI-only parts (live-site confirmation prompt, `runScopeFor`) are not needed because the skill stays local-only.
  - The vision bootstrap (`apps/cli/src/vision/ensure-vision.ts`, `apps/cli/src/commands/model.ts`) exists only in the CLI. On the skill path today nobody starts the model server: `run init` takes `visionUrl` (`run-manager.ts:530`), so healing is skipped. It must move before the CLI is deleted.
  - `.demo/` is git-ignored. The only tracked "run artifacts" are 3 files each under `apps/api/src` and `apps/cloud/src` (deleted with those apps), 2 under `ml/reports` (moved), and the gitlink `sentra-fidelity/analysis/local-operations/raw/tmp/daemon-repo`.
  - The fidelity scorer reads only `probes/`, `profiles/`, `reference-baselines/` and the generated `baselines/` and `runs/`. Deleting `reports/` and `analysis/` is safe. Do not delete `reference-baselines/`, `probes/` or `runs/`.
  - Measured fidelity starting point (Windows profile on macOS host, `sentra-fidelity/reports/windows-profile-reference/report.json`, deleted in P1): layout 262/276 (94.9%), text 18/24 (75%), input 28/36 (77.8%), pixels 26/26, identity 24/24 (identity is fitted from the reference). P2 re-measures it before any change.
  - The stash named in the spec (`stash@{0}`) does not exist (`git stash list` is empty). `docs/assets/*` and `docs/research/findings.md` are already on main.

## Unresolved questions
1. **Non-fidelity unmerged branches:** `chore/submission-cleanup` (1), `fix/public-mode` (2), `overnight/plan` (2, hackathon docs), `sentra-cloud/deploy-fixes` (3), `url-speed` (1, "Live URL runs: 4 slots…"), `wip-local-changes-2026-11-28` (1). Delete after P4 has read `url-speed`? Recommend yes: they are product/cloud/hackathon work. P1 leaves them alone.
2. **Fidelity bridge:** make `sentra-fidelity` a root workspace so the scorer measures the runner's real compat code via `@sentra/runner/public`? That aligns it to TypeScript 7 and drops its own lockfile. Recommend yes. The alternative (export the runner profile as fidelity JSON) means the scorer tests its own implementation, not the runner's.
3. **Mobile Chrome reference:** no Android baseline exists. Capture one from a real Android phone (Chrome remote debugging, `sentra-fidelity` `--real`)? Otherwise `android-chrome` is accepted on identity and touch probes only.
4. **Chrome pin:** reference baselines are Chrome 158.0.8127.89. Local Chrome is 158.0.8127.88 and will auto-update, which breaks `findBaseline`. With `baseline.yml` deleted there is no way to recapture Windows. Pin Chrome for Testing 158 for scoring via `CHROME_PATH`? Recommend yes.
5. **Compat profiles and browser channel:** Windows/Android fidelity is scored on stock Chrome, but the runner defaults to headless-shell. Should `windows-chrome`/`android-chrome` force `SENTRA_BROWSER_CHANNEL=chrome`? Recommend yes.
6. **Font install on macOS:** `system-ui`/Segoe UI substitution needs a metric-patched Selawik installed user-level (`~/Library/Fonts`) or mapped via `Page.setFontFamilies`. Is a user-level font install acceptable?
7. **Replay reduction trade-off:** cut "other repros" in `verify` from 2 to 1 per side, escalating to 2 on disagreement? It saves time but weakens the stability signal. Recommend yes, with the escalation rule.
8. **Model weights:** manifest URLs are `example.invalid`. Use local import from `~/dev/personal/sentra-ml/models/local-gguf` with SHA check (recommended for personal use), or upload to Hugging Face?
9. **Exploratory testing agents:** after P5, should Functional/Chaos agents keep step-by-step browser driving, or only author typed scenarios that the runner executes? Recommend authoring only, with one exploratory agent kept as an option.
10. **Historic plan docs:** delete `docs/sentra-demo/` (dashboard plan) and keep `docs/sentra-run/`, `docs/sentra-local-model/` as history? Remove front-end and API patterns plus front-end-only skills (`fe-api-gen`, `frontend-design*`, `front-end-tester`, `improve-ui`, `hackathon-strategist`) from `.ai/skills` and `.claude/skills`? Recommend: delete `docs/sentra-demo`, the FE/API patterns and `hackathon-strategist`. Keep the other generic skills.
11. **`sentra-ml` history:** `git init` it with one import commit (no remote)? Or keep the history by `git filter-repo` extraction?
12. **Codex subagents default:** docs say subagents are on by default. Local `codex features list` (0.172.0) shows `multi_agent` deprecated (enabled in user config) and `multi_agent_v2` stable but off. P7-A settles which flag the adapter requires.

## Resolved (2026-11-30, user approved)
1. Push the 6 non-fidelity unmerged branches to origin, then delete them locally (after P4 has read `url-speed`).
2. Yes: `sentra-fidelity` becomes a root workspace.
3. No Android baseline now; Windows first. `android-chrome` accepted on identity + touch probes only.
4. Yes: pin Chrome for Testing 158 for scoring via `CHROME_PATH`.
5. Yes: compat profiles force `SENTRA_BROWSER_CHANNEL=chrome`.
6. Yes: user-level font install in `~/Library/Fonts` is acceptable.
7. Keep 2 replays per side until P2 timings show verify replays are the bottleneck; then 1 with escalation on disagreement.
8. Local import from `~/dev/personal/sentra-ml/models/local-gguf` with SHA check. No upload.
9. Functional/Chaos agents author typed scenarios only; runner executes. One exploratory agent kept as an option.
10. Delete `docs/sentra-demo/`, FE/API patterns, front-end-only skills and `hackathon-strategist` from repo skills. Keep other generic skills.
11. `sentra-ml`: plain `git init` with one import commit, no remote.
12. P7-A tests the flag on installed Codex; adapter uses whichever actually works.
