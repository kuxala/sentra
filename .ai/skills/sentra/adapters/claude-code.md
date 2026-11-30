# Claude Code adapter

Mechanics for running `SKILL.md` in Claude Code. Everything not here is in `SKILL.md`.

## Install
- Source: `$SENTRA_HOME/.ai/skills/sentra`. Copies: `<repo>/.claude/skills/sentra` and `~/.claude/skills/sentra` (`npm run install:skill` from `$SENTRA_HOME`; they must stay identical, `diff -rq`).
- After `npm run install:skill`, start a new session: a session that listed the skill earlier can serve the old text from the Skill tool. If the loaded text has no `adapters/` line, read `<skill dir>/SKILL.md` from disk.
- Invoked with `/sentra` or the Skill tool. The skill's base directory is `<skill dir>`; role prompts are `<skill dir>/agents/<role>.md`.

## Runner daemon
You may start it: `cd "$SENTRA_HOME" && sr daemon start` (port 5182, `PORT` overrides). Never stop a daemon you did not start.

## Starting role agents
- One Agent (Task) call per role agent. Agents of the same step go in ONE message, so they run in parallel. Never one per message when the step starts several.
- `subagent_type`: `general-purpose`.
- `model` always explicit: default tier → `sonnet`; strong tier → `opus` (fixer only).
- `description`: `sentra <role> <bugId|run>`.
- Prompt: as `SKILL.md` "Every agent prompt" says, plus the `sr() {...}` definition line, so the agent can call the runner.
- Waiting: agents run in the background and notify on completion. Do the step's runner work meanwhile (for example `scenario run` while the exploratory agent runs). Do not poll with sleeps.

## Tokens and spans
- `agent record` `harness`: `claude-code`.
- `model`: the label you passed (`sonnet`, `opus`).
- Each Agent result reports one total token count and a duration; input and output are not split. So the span's `inputTokens` and `outputTokens` stay null, and you append the total to `<run>/agents/tokens.jsonl`, one line per agent: `{"role":"<role>","bugId":<"SN-n"|null>,"totalTokens":<n|null>,"startedAt":"<ISO>","endedAt":"<ISO>"}`. In the final message print the per-role sum and the run total from that file. Never estimate a missing count.
- `startedAt`: your clock right before the Agent call message. `endedAt`: your clock when its completion notification arrives.

## Parallel limits
At most 3 model agents at once, at most 2 fixers (`SKILL.md`). Browser slots are the runner's.
