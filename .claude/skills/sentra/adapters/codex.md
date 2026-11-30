# Codex adapter

Mechanics for running `SKILL.md` in OpenAI Codex CLI. Everything not here is in `SKILL.md`. Facts below were observed on `codex-cli 0.172.0` (`docs/sentra-local/p7-handoff.md`, slice A) or are stated in the Codex docs; nothing else is claimed.

## Install
- Skill: `<repo>/.agents/skills/sentra` or `~/.agents/skills/sentra` (copy or symlink of `$SENTRA_HOME/.ai/skills/sentra`). `~/.codex/skills` is also read. `npm run install:skill` from `$SENTRA_HOME` installs `~/.agents/skills/sentra` and `~/.agents/skills/writing-qa-walkthroughs` (the walkthrough author reads it).
- Role agents: six custom agents in `~/.codex/agents/` (`npm run install:skill` copies `adapters/codex-agents/*.toml` there): `sentra_walkthrough`, `sentra_chaos`, `sentra_triage`, `sentra_repro_writer`, `sentra_fixer`, `sentra_exploratory`. Underscores only: the spawn tool rejects hyphens. Project-local `.codex/agents/` is not loaded in an untrusted project, so use the global folder.
- Invoke explicitly: `$sentra` (optionally "test this branch" / a PR number), or `/skills` → sentra. Run settings come from `<repo>/.sentra/config.json` (`SKILL.md` Inputs). `agents/openai.yaml` turns implicit invocation off because a run writes `.sentra/` and worktrees in the target repo.

## Required flags (the user's `config.toml` is never edited; pass these per run)
```bash
codex -s workspace-write \
  -c sandbox_workspace_write.network_access=true \
  --add-dir "<repo>/.git" \
  [--add-dir "<worktree parent>"]   # only if worktrees live outside the repo; default .sentra/worktrees is inside
# non-interactive: codex exec <same flags> "\$sentra"
```
- `network_access=true` is required: without it the sandbox cannot reach the runner on `127.0.0.1:5182` (loopback is blocked by default).
- `--add-dir <repo>/.git`: git writes under `.git` (worktree refs, index locks) are denied in `workspace-write` without it.
- No subagent feature flag is needed: spawn worked with default config, with `multi_agent_v2` and with `multi_agent`. `agents.max_concurrent_threads_per_session` was not probed; the default ran two agents in parallel.
- `danger-full-access` (the user's default) also works but gives the agents the whole machine; prefer the flags above.

## Runner daemon: the user starts it, outside Codex
Chromium cannot launch inside the Codex `workspace-write` sandbox (macOS seatbelt, `bootstrap_check_in ... Permission denied`). So the daemon must run outside it, started by the user before `$sentra`:
```bash
cd "$SENTRA_HOME" && node_modules/.bin/tsx apps/runner/src/cli.ts daemon start   # or: npm start (demo app + runner)
```
Preflight: `sr daemon status`. Not running → stop and print that command for the user. The user's daemon is never stopped by the run. Never `daemon start` from inside Codex: a daemon started in the sandbox cannot open a browser. App start, vision server, worktrees and browsers are all done by that daemon, so they need no sandbox access.

## Starting role agents
- Spawn one agent per role agent of the step, all in the same turn, then wait for all. Use `agent_type` = `sentra_<role>` (`sentra_repro_writer` for repro-writer) and a `task_name` of `[a-z0-9_]` only, e.g. `fixer_sn_1`.
- Message to each agent: as `SKILL.md` "Every agent prompt" says, with the role file as an absolute path (`<skill dir>/agents/<role>.md`) and the `sr() {...}` definition line.
- Tiers: the TOML sets the model. Default tier = no `model` key, so the agent inherits the session model (`model` in `~/.codex/config.toml`). Walkthrough authors run the default tier. Strong tier (fixer only) = `gpt-6.2-astra` (listed in this account's `~/.codex/models_cache.json` as the most capable model). Change it in `~/.codex/agents/sentra_fixer.toml` if the account lacks it. Observed in the first full run: the fixer child still ran the session model, so check the `model` column of the token helper and report the model actually used.
- Waiting: wait for the spawned agents; do the step's runner work in your own thread meanwhile.

## Tokens and spans
- `agent record` `harness`: `codex`. `model`: the model the child ran (from the helper below).
- Codex does not report child tokens to the parent (`--json` `turn.completed` holds only the parent's own usage). Each thread writes its own rollout. Note the run start (`date -u +%Y-%m-%dT%H:%M:%SZ`) just before `run init`. At run end, before `metrics`:
  `node "$SENTRA_HOME/.ai/skills/sentra/scripts/codex-tokens.mjs" --since <run start ISO> --cwd <repo>`
  Reply: `{orchestrator, children}`. Record one span per child (role from `role` `sentra_<role>`, `sentra_repro_writer` → `repro-writer`; `bugId` of the bug you started it for, matched by role and `startedAt`, else null) and one span with role `orchestrator` from the orchestrator entry, each with `startedAt`, `endedAt`, `model` and the four token fields: `inputTokens` (uncached), `cacheCreationInputTokens` (null on Codex), `cacheReadInputTokens`, `outputTokens`. Under the sandbox, reading `~/.codex/sessions` may be denied: then tokens stay null and you use your own clock for the spans.
- Cost is not reported by Codex: `costUsd` null.

## No subagents
Use this when spawning is unavailable or not parallel in the user's Codex (spawn fails, or agents return one after another). Say which path ran in one line before the run summary in the final message.

**Process-parallel (recommended when `codex exec` works from your shell).** The runner gates (`plan compile`/`plan validate`, `triage record`, `repro check`) check every child's output, so children need no trust. Per role agent:
```bash
codex exec -s workspace-write -c sandbox_workspace_write.network_access=true --add-dir "<repo>/.git" \
  [-m <model for the tier>] --json \
  --output-schema "<skill dir>/adapters/codex-report.schema.json" \
  -o "<run>/agents/<role>-<n>.json" "<agent prompt>" > "<run>/agents/<role>-<n>.jsonl" &
```
Start all children of a step together (`&`), `wait`, then read each `-o` file (`status`, `summary`).

Walkthrough stage authors may instead return the doc itself: tell the author its final answer is the doc JSON, and run
```bash
codex exec <same flags> [-m <default-tier model>] --json \
  --output-schema "<skill dir>/adapters/walkthrough-doc.schema.json" \
  -o "<repo>/.sentra/walkthroughs/<file>" "<agent prompt>" > "<run>/agents/walkthrough-<code>.jsonl" &
```
After `wait`, run `sr walkthrough validate --runId <id> --file <file>` for each doc. On `walkthrough-invalid`, start that author again with the file path and the exact errors, until ok. Lead and single authors (brief and index) write and validate their files themselves. In the subagent path every author validates its own files. Tokens per child: the `turn.completed` `usage` line in its `.jsonl` (`input_tokens`, `output_tokens`). Not probed: whether a sandboxed orchestrator may start `codex exec` (it writes `$CODEX_HOME/sessions`); if that fails, start the children from an unsandboxed shell or use the sequential path.

**Sequential.** Run the same Steps; play each role yourself, one at a time. Before each role write "--- role <role>, fresh context: only the inputs below ---", read only its `agents/<role>.md` and the inputs `SKILL.md` lists for it, and follow its write limits exactly. Tokens are not separable: record each span with null tokens. Slowest path; the runner work is unchanged.
