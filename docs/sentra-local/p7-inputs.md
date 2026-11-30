# P7-B/C inputs: skill changes collected at integration

Collected from the P2, P4, P5, P6 and P7-A handoffs when `p2-timing` … `p7a-codex-probe` were merged into `main` (branch `integrate`). Runner and contract changes are already done; everything below is skill text (`.ai/skills/sentra/**`, then copy to `.claude/skills/`). Not applied at integration.

## From P2 (`timings.md` notes)
- Triage agents must keep the full `session open` reply (a piped `tail` lost the session id and leaked the only slot). Consider an orchestrator-side `session list` / auto-close on agent end.
- Visual agent: resubmit keys left BLOCKED by the baseline barrier.
- Chaos tester: do not re-run keys up to the round cap.
- The `agent record` hook (subagent span) is already in `SKILL.md`; P7 keeps it in the harness-neutral core.

## From P4 (speed)
1. Default slots come from the machine capacity cache. Do not pass `requestedBrowserSlots` unless the user asks. Run `capacity calibrate` only on a declared disposable fixture (`demo-verify --calibrate` shows the pattern).
2. Call `verify` with `replayMode: "runner"`. Delete the orchestrator replay loop (`scenario run` / `visual check` per side, then `verify record-scenarios`). `verify replay` is now registered as well.
3. Issue `verify` calls for different bugs in parallel; the runner queues beyond its limit (`floor(slots/2)`, max 2).
4. `baseline check` with every bug id in one call; read `reused` to see which bugs skipped fresh dev attempts.

## From P5 (cheap)
- Mapper, functional and chaos prompts author typed scenarios with described targets (`clickOn`) (index decision 9). One exploratory agent kept as an option.
- Test execution is `scenario run` by the orchestrator; no step-by-step agent driving.
- Triage: orchestrator calls `triage retry` (no keys = every FAIL). Triage agents only classify and write bug notes. Per key: `stable-fail | flaky | inconclusive`, `attemptId`, `retrySignature`.
- `triage record` takes `retry.attemptId` from `triage retry` and `retry.evidence` = `retrySignature`; the attempt must exist in `steps.jsonl` (`retry-attempt-unknown` otherwise).
- Agents never view screenshots for targeting. Healing is runner-side: `run init` with `localModel` auto (default) starts the vision server when the model is cached (now inside `RunManager.init`).
- Model setup: `sentra-runner model import --path <dir>` (field `path`), then `model status`.

## From P6 (fidelity)
- Compat profiles are opt-in per run: `run init` `extraProfiles: ["windows-chrome" | "android-chrome"]` (hand tests may also name them). They force stock Chrome (`channel: chrome`); missing Chrome answers `channel-unavailable`.
- `windows-chrome` needs `~/Library/Fonts/SentraLayoutSans-{Regular,Bold}.ttf` (else `condition-not-applied`) and a Chrome 158 major (identity pin).
- Coverage wording in reports: "simulated Windows/mobile Chrome conditions", never OS/device equivalence. `android-chrome` is accepted on identity + touch only.
- Adding compat profiles changes the profile mix, so the cached capacity tier falls back to 1 until recalibrated.

## From P7-A (Codex probe)
- Codex flags: `-s workspace-write -c sandbox_workspace_write.network_access=true`, `--add-dir <repo>/.git`, `--add-dir <cache dir>`, `--add-dir <worktree parent>` if worktrees are outside the repo. No subagent feature flag needed.
- Role agents in `~/.codex/agents/*.toml`, underscore names only (`task_name` rejects hyphens). Project-local `.codex/agents/` does not load in untrusted projects.
- Browser cannot launch under the Codex seatbelt: the runner daemon must be started by the user outside the sandbox (`npm start`); the agent reaches it over loopback.
- Replace `npx tsx` with `$SENTRA_HOME/node_modules/.bin/tsx` in skill text.
- Subagent tokens are not in the parent's `--json`; recover them from each child's `$CODEX_HOME/sessions/**/rollout-*.jsonl` (`parent_thread_id`, last `token_count`).
- Skills discovered from `<repo>/.agents/skills/<name>`, `~/.agents/skills/<name>` and `~/.codex/skills`.
