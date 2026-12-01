# Claude Code adapter

Mechanics for running `SKILL.md` in Claude Code. Everything not here is in `SKILL.md`.

## Install
- Source: `$SENTRA_HOME/.ai/skills/sentra`. Copies: `<repo>/.claude/skills/sentra` and `~/.claude/skills/sentra` (`npm run install:skill` from `$SENTRA_HOME`; they must stay identical, `diff -rq`). `writing-qa-walkthroughs` is installed beside it; the walkthrough author reads it.
- After `npm run install:skill`, start a new session: a session that listed the skill earlier can serve the old text from the Skill tool. If the loaded text has no `adapters/` line, read `<skill dir>/SKILL.md` from disk.
- Invoked with `/sentra` (optionally "test this branch" / a PR number) or the Skill tool. The skill's base directory is `<skill dir>`; role prompts are `<skill dir>/agents/<role>.md`.

## Runner daemon
You may start it: `cd "$SENTRA_HOME" && sr daemon start` (port 5182, `PORT` overrides). If you started it, stop it (`sr daemon stop`) after the final `run summary`. Never stop a daemon you did not start.

## Starting role agents
- One Agent (Task) call per role agent. Agents of the same step go in ONE message, so they run in parallel. Never one per message when the step starts several.
- `subagent_type`: `general-purpose`.
- `model` always explicit: fast tier → `haiku` (`sr go` authors when `tier` is `fast`, triage after rule triage); default tier → `sonnet` (walkthrough and chaos authors, triage, repro-writers, exploratory); strong tier → `opus` (fixers only).
- `description`: `sentra <role> <bugId|doc code|run>` (for example `sentra fixer SN-1`, `sentra walkthrough CART`). At run end you read each span's role and bug id from it.
- Prompt: as `SKILL.md` "Every agent prompt" says, plus the `sr() {...}` definition line, so the agent can call the runner.
- Fast-path walkthroughs: when `sr go` provides an `author-*.prompt.md` pointer, pass it verbatim; the walkthrough subagent reads ONLY that prompt file and must NOT open `agents/walkthrough.md` or `writing-qa-walkthroughs/SKILL.md` unless `tier: default` and the prompt lacks inline rules.
- Waiting: agents run in the background and notify on completion. Do the step's runner work meanwhile (for example `scenario run` while the exploratory agent runs). Do not poll with sleeps.

## Tokens and spans
- `agent record` `harness`: `claude-code`. `model`: the label you passed (`sonnet`, `opus`); for the orchestrator span, the helper's model.
- Note the run start (`date -u +%Y-%m-%dT%H:%M:%SZ`) just before `run init`. At run end, before `metrics`, read every span from the session transcripts:
  `node "$SENTRA_HOME/.ai/skills/sentra/scripts/claude-tokens.mjs" --since <run start ISO> [--agent <agentId> | --find <run name>]`
  The session comes from `$CLAUDE_CODE_SESSION_ID`. Pass `--agent` or `--find` only when you, the orchestrator, run as a subagent (your transcript is then a subagent transcript).
- Reply: `{orchestrator, children, totals}`. Record one `agent record` span per child (role and `bugId` from its description `sentra <role> ...`; `startedAt`, `endedAt` and the four token fields from the helper) and one span with role `orchestrator` from its orchestrator entry. Token fields: `inputTokens` (uncached), `cacheCreationInputTokens`, `cacheReadInputTokens`, `outputTokens`. `costUsd` null.
- Helper fails or the transcript is missing: record each span with your own clock (before the Agent call message, at its completion notification) and null tokens. Never estimate a missing count.

## Parallel limits
At most 3 model agents at once, at most 2 fixers (`SKILL.md`). Browser slots are the runner's.
