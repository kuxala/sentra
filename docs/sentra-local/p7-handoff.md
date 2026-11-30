# P7 handoff

## Slice A — Codex capability probe

Probed 2026-11-30 on `codex-cli 0.172.0`, ChatGPT login, macOS arm64 (Darwin 25.6.0). Nothing in `~/.codex` was changed.

How it was run:
- Scratch git repo outside sentra. Per-invocation flags only (`-s`, `-c`, `--enable`, `--add-dir`).
- Where user config mattered, a scratch `CODEX_HOME` held a symlink to `auth.json` and nothing else (default config). `~/.codex/config.toml` has `sandbox_mode = "danger-full-access"`, `approval_policy = "never"` and `[features] multi_agent = true`, so it hides sandbox behaviour.
- Skill probes used a fake `HOME` with `CODEX_HOME=~/.codex`.
- Subagent probes used custom agents in a scratch `CODEX_HOME/agents/`.
- A pre-existing daemon (pid 65240) was already on 5182. It was only read (`/health`), never started or stopped. Probe daemons ran on 5196–5199 and were killed.

### Results

| # | Probe | Result | Evidence / config |
|---|---|---|---|
| 1a | AGENTS.md loading | yes | cwd `repo/sub/deep`: root, sub and deep `AGENTS.md` all in context, plus global `~/.codex/AGENTS.md`. Docs: https://learn.chatgpt.com/docs/agent-configuration/agents-md |
| 1b | Skill from `<repo>/.agents/skills/<name>` (symlinked dir) | yes | Listed; `$reposkill` printed `CODEWORD-reposkill-OK` |
| 1c | Skill from `~/.agents/skills/<name>` (symlinked dir) | yes | Fake `HOME`; `$homeskill` printed `CODEWORD-homeskill-OK` |
| 1d | `~/.codex/skills` still honoured | yes | `loki-mode` and `traceme-ui-refresh` (real entries there) were listed |
| 2a | Subagents spawn with no flags | yes | Default config (no `config.toml`): spawn and wait worked. Docs say on by default: https://learn.chatgpt.com/docs/agent-configuration/subagents |
| 2b | `multi_agent_v2` vs `multi_agent` | no difference seen | Default, `--enable multi_agent_v2`, and `--enable multi_agent --disable multi_agent_v2` all spawned custom agents the same way. `codex features list`: `multi_agent` deprecated, `multi_agent_v2` stable. Every run with `multi_agent=true` in user config prints a deprecation notice as an `error` item in `--json`. No flag needed |
| 2c | Parallel | yes | Two agents each ran `sleep 20; date +%s`. Replies were 6 s apart (`1796024600` and `1796024606`), where sequential would be at least 20 s. Whole run 52–55 s, including model overhead |
| 2d | Custom agent TOML with per-agent model | yes, global only | `$CODEX_HOME/agents/*.toml`. `probe_a` with `model = "gpt-6.1-terra"` ran as that model. `probe_b` with no model inherited the parent. `agent_type` enum listed `probe_a`, `probe_b`, `default`, `explorer`, `worker` |
| 2e | Project-local `.codex/agents/` | no, until the project is trusted | `warning: Untrusted project-local configuration is disabled. Run codex exec --trust ...`. Agents were not loaded. `-c projects."<path>".trust_level="trusted"` did not lift it. `--trust` persists config, so it was not used |
| 2f | Spawn tool constraints | observed | `task_name` must be `[a-z0-9_]`; hyphens are rejected. Custom agent names in the TOML must use underscores to be selectable |
| 3a | `daemon start` (detached child) under `workspace-write` | yes, with `network_access=true` | Needs `-c sandbox_workspace_write.network_access=true`. `cli.ts daemon start --port 5197` returned ok, and the detached daemon outlived `codex exec`. Without network access, no start result and nothing listening on 5196 |
| 3b | `npx tsx $SENTRA_HOME/...cli.ts` | fails from the target repo | npx looks for `tsx` in cwd, then tries the registry: `ENOTFOUND` without network, `EPERM` on `~/.npm/_cacache` with network. Use `$SENTRA_HOME/node_modules/.bin/tsx` instead |
| 3c | Loopback `http://127.0.0.1:5182/health` | no by default, yes with `network_access=true` | Default `workspace-write`: curl exit 7. With `-c sandbox_workspace_write.network_access=true`: `{"status":"ok","pid":65240,"port":5182}`. Docs: https://learn.chatgpt.com/docs/agent-approvals-security. Loopback is not documented there |
| 3d | Playwright Chromium from `~/Library/Caches/ms-playwright` | no (blocked) | Under `workspace-write`, with or without network access, with extra `--add-dir`: `FATAL mach_port_rendezvous_mac.cc:159 ... bootstrap_check_in ... Permission denied (1100)`, SIGTRAP. The same script passes outside the sandbox (`PW_OK`). No per-invocation config found that fixes it, so a browser needs a non-sandboxed process |
| 3e | Write `.sentra/` in the target repo | yes | Workspace file write works |
| 3f | `git worktree add` | no by default, yes with `--add-dir <repo>/.git` | Default: `cannot lock ref ... .git/refs/heads/...: Operation not permitted`. With `--add-dir <repo>/.git`: worktree inside the repo (`.sentra/wt-v1`) worked. A worktree outside the repo also worked with `--add-dir <path>`; the agent's output for it was not captured, so only the created directory was seen |
| 3g | Write `~/Library/Caches/sentra-qa` | no by default, yes with `--add-dir <dir>` | Default: `mkdir: Operation not permitted`. With `--add-dir ~/Library/Caches/sentra-qa-probe-v1` the write worked. The real dir did not exist; a probe dir was used and removed |
| 4 | Subagent tokens visible to parent | no | `turn.completed.usage` equals the parent's own rollout total. `--json` has no spawn events (`collab_tool_call` `wait` items with empty `receiver_thread_ids`). Each subagent has its own `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`. Its `session_meta` carries `parent_thread_id`, and its last `token_count` event has `info.total_token_usage`. Recoverable from there: cost is not in `--json`. Not proven: that the parent total excludes children. Parent totals (104–122k) did not match any child sum |
| 5 | View a PNG on disk mid-run | yes | Image not attached, read-only sandbox. The agent reported `ZEBRA-4471` via `tools.view_image`. The filename did not contain the text |
| 6 | `codex exec --json` / `--output-schema` / `-o` | yes | JSONL events: `thread.started`, `turn.started`, `item.started`/`item.completed` (`agent_message`, `command_execution`, `collab_tool_call`, `error`), `turn.completed` with `usage` (`input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_output_tokens`). The schema-conforming reply was written to the `-o` file |

### Config the adapter needs (observed)

- `-s workspace-write -c sandbox_workspace_write.network_access=true`
- `--add-dir <target repo>/.git`, `--add-dir <cache dir>`, and `--add-dir <worktree parent>` if worktrees go outside the repo
- Role agents installed in `~/.codex/agents/` with underscore names
- No subagent feature flag. Optionally `agents.max_concurrent_threads_per_session` (not tested)

### Blockers for the runner (report only, no patch here)

- A browser cannot launch under the `workspace-write` seatbelt (3d). The runner daemon must run outside the sandbox, started by the user (`npm start`), with the agent reaching it over loopback (needs `network_access=true`). A daemon started by the agent cannot launch Chromium.
- `npx tsx` must be replaced by `$SENTRA_HOME/node_modules/.bin/tsx` in skill text (3b).
- The Codex shell wrapper printed `zsh: nice(5) failed: operation not permitted`. It was harmless in the probes.

### Not probed

- `agents.max_concurrent_threads_per_session` and `agents.default_subagent_model`.
- Whether `.codex/agents/` loads once the project is trusted. Only the warning was observed.
- Unattended `--sandbox danger-full-access` as a fallback. It is the user's current default, and Chromium works outside the sandbox.
- A full `$sentra` run.
- Parent tokens including subagent tokens (see row 4).
