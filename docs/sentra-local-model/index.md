# Sentra Local Vision Model — self-healing clicks and plain-English steps · Technical Implementation

Implementation plan for running the public UI-Venus-1.5-2B vision model locally inside `npx sentra-qa`, downloaded lazily, used for (1) self-healing: a `click`/`clickText` step whose target is not found is retried by locating the target on the screenshot, and (2) plain-English click steps (`clickOn`). Scope = the npm CLI's local runs (and therefore `/sentra` via `npx sentra-qa runner`), the runner, contracts, dashboard, PR comment, HTML report. Out of scope = cloud-hosted inference, fine-tuning, training data, charts/maps accuracy work, other customer types.
Input (read-only): our eval numbers in `README.md` §1; research summary in the Decisions below.

## How to use these docs
- Each `pN.md` is a self-contained phase for one subagent (or several, one per slice).
- No code snippets — phases name files plus the patterns to read first.
- Read the pattern for a governed file type before editing it (`AGENTS.md` → Patterns table).
- Worktree per agent from `origin/main` (after PR #18 is merged): `../sentra-wt/lm-<phase>`, branch `local-model/<phase>`; integration branch `local-model/main`. Same executor/reviewer flow as `docs/sentra-cloud/AGENT_PROMPT.md`.

## Phases & ordering
| Phase | Title | Layer | Depends on |
|---|---|---|---|
| P1 | Spike: GGUF accuracy, latency, pins | `ml/` research (gate) | — |
| P2 | Contracts: `clickOn` step, `healing` step field, config, model manifest | `packages/contracts` | — |
| P3 | `@sentra/local-vision`: download, cache, server lifecycle, grounding client | new `packages/local-vision` | P2 (P1 fills pins) |
| P4 | Runner: healing hook, `clickOn` execution, counting and report | `apps/runner` | P2, P3 interface |
| P5 | CLI: lazy model, flags, `model` commands, wiring, bundle, README | `apps/cli` | P2, P3 |
| P6 | Surfaces: dashboard badge, PR comment line | `apps/main-fe`, `apps/cli/src/github` | P2 |

Waves: **W1** P1 + P2 in parallel → merge P2. **W2** P3 (uses placeholder pins until P1 lands; P1's pins merged before W3 ends). **W3** P4 + P5 + P6 in parallel. **Gate:** P1's go/no-go decides whether W3 ships healing on by default (see Decisions).

## Naming convention
- Feature slug: `sentra-local-model`. Package: `@sentra/local-vision` at `packages/local-vision/`.
- New hand-test step: `clickOn` (plain-English description of what to click).
- New step-log field: `healing`. Outcome values: `healed`, `not-found`, `unavailable`, `skipped`.
- Config: `ai.localModel` in `sentra.config.json` with values `auto` (default) and `off`; CLI flag `--no-ai` = `off`.
- CLI commands: `sentra model install`, `sentra model status`, `sentra model remove`.
- Cache folder: macOS `~/Library/Caches/sentra-qa/models`, Linux `$XDG_CACHE_HOME/sentra-qa/models` (default `~/.cache/...`), Windows `%LOCALAPPDATA%\sentra-qa\Cache\models`; override with env `SENTRA_MODEL_DIR`.
- Run-level field passing the server address to the runner: `visionUrl` (nullable).
- User-facing name: "vision model" (never "AI agent"); label in UI: "Healed by vision".

## Parallel execution (subagent rules)
- **Sequence shared touchpoints first.** P2 (contracts) merges before P3–P6 fan out. Never parallelize edits to the same shared file.
- **One subagent per independent phase or slice.** Independent slices launch as N agents in one message — never sequentially.
- **Split a big phase further (intra-phase delegation).** A phase agent delegates to its own sub-agents, one per slice listed in its "Files" section, then integrates. Keep shared-file edits within the phase sequenced.
- **Each subagent prompt includes:** its phase file or slice, the patterns to read, the skill to invoke, input and output paths, the files it owns, success criteria, and the rule "do not reinterpret; report back if ambiguous".
- **Model selection — always explicit** (OpenCode/DeepSeek mapping from `AGENTS.md`): fast `deepseek-v4.1-flash` read-only only; default `deepseek-v4.1-flash` for code and tests; strong (`kimi-k3.1-pro` / `qwen4-max`) for P1's analysis, cross-layer debugging and review.
- **Read the pattern before editing** any governed file.
- **Escalation:** a thin or wrong slice from the default model is re-run on the strong model with the feedback verbatim.
- **Never:** commit secrets, push to `main`, publish to npm, upload to Hugging Face, touch the VPS, or run `npm test` at the repo root from a worktree (it opens browsers). Unit tests per workspace are allowed.

## Decisions (locked during discovery — do not re-derive)
1. **Model:** public `inclusionAI/UI-Venus-1.5-2B` (Qwen3-VL architecture, apache-2.0). Not our tuned weights (tuned on a private app; tuning gave +0.6 pts). Per-app tuning is dropped as unscalable.
2. **Expectation, stated honestly:** on our eval the untuned 2B hits 67% of click targets vs Sonnet 77% overall; 90% vs 90% on named labels; 23% vs 50% on charts. So it is used for named things (buttons, links, fields), never as a judge of correctness.
3. **Runtime:** llama.cpp `llama-server` prebuilt binary (pinned build tag, checksum-verified), lazily downloaded per platform, spawned locally on a free port, called over its OpenAI-compatible `/chat/completions` with an image. Not node-llama-cpp (no vision), not Ollama (separate install), not ONNX (no Qwen3-VL support found).
4. **Weights:** GGUF text model + `mmproj` projector. Default quantization Q4_K_M (~1.3 GB) + mmproj F16 (~0.8 GB) ≈ 2.1 GB, unless P1 shows Q8_0 is needed. Source: the third-party `noctrex/UI-Venus-1.5-2B-GGUF` files pinned by SHA-256 **only if** P1 verifies them against our own conversion of the official weights; otherwise our own conversion, which the user uploads to a Hugging Face repo they choose (agents never upload).
5. **Prompt and output:** the UI-Venus paper's grounding prompt (Appendix A.2): "Output the center point of the position corresponding to the following instruction: {instruction}. The output should just be the coordinates of a point, in the format [x,y]. Additionally, if the task is infeasible (e.g., the task is not related to the image), the output should be [-1,-1]." Coordinates are on a 0–1000 scale; `[-1,-1]` means not found. Temperature 0, max 24 output tokens.
6. **Roles:** both. (a) Self-healing: when a `click` (testid) or `clickText` step fails because its target is not found or not actionable, one vision attempt is made; on success the click is performed at that point and the step passes **with a warning** "Healed by vision: update your test (<original target> not found)". Healing never applies to `type`, `press`, `expect` or `open`, and never turns a failed `expect` into a pass. (b) `clickOn`: tries an accessible-name text match first (short budget), then vision.
7. **When the model is used ("lazy, on first need"):**
   - Plain `npx sentra-qa` with no `clickOn` steps and no cached model downloads nothing and starts no model.
   - Any `clickOn` step in the tests → the CLI ensures the model before testing starts (progress bar in the terminal), then starts the server.
   - Model already cached → the CLI starts the server at run start in the background, so healing is available.
   - Model not cached and a click needed healing → that step records healing outcome `unavailable`. At the end of the run, an interactive terminal (TTY, not CI) asks once "Download the vision model (2.1 GB) and re-run the N failed checks? [Y/n]". Non-interactive runs only print the hint `npx sentra-qa model install`.
   - `--no-ai` or `ai.localModel: off` → no download, no server, healing `skipped`, and `clickOn` steps fail with a clear message.
8. **Platforms:** macOS arm64 (Metal), macOS x64, Linux x64, Windows x64 (CPU builds). Others → vision `unavailable` with a one-line message. Never crash a run because of the model.
9. **Budgets:** model call timeout 60 s on CPU (first call includes load), 20 s after warm-up; at most 1 vision attempt per step; at most 20 healed steps per run (then `skipped`). Server is stopped with the run (Ctrl-C included), on every OS.
10. **Determinism and honesty:** every vision decision is logged in the step's `healing` field (instruction, click point, model label, duration, outcome). Counts in tables and reports show healed checks separately ("24 passed (2 healed), 1 failed"). A healed step's screenshot is the one after the click.
11. **Cloud CI:** out of scope for this plan. The PR comment shows the healed line only when the data has it (GitHub runners run the same CLI, so healing works there if the model downloads; CI caching of the model is a follow-up).

## Unresolved (ask the user, don't decide)
- Hugging Face account for our own GGUF, if P1 rejects the third-party files.
- Whether the root demo (`npm test`) should also enable healing (default: no change).
