---
name: agent-manager
description: Use when the user asks to check on, message, coordinate or manage other coding agents running in tmux panes next to this session — opencode/DeepSeek, Codex, Gemini or other Claude sessions ("check on the other agent", "tell deepseek to…", "what is codex doing", "can you see the other terminals", "manage the whatsapp agent"), or when another agent edits the same working tree and work must be coordinated.
---


# Agent Manager — other agents in tmux

The user runs several agents side by side in one tmux window (Claude sessions, opencode on DeepSeek, Codex). They share ONE git working tree. This skill is how to see them, talk to them, and keep them from clobbering each other.

## Quick reference

All commands: `bash .claude/skills/agent-manager/scripts/agents.sh <cmd>`

| Need | Command |
|---|---|
| Who is running, busy or idle | `list` (current session) / `list-all` |
| What an agent is doing now | `read <pane> [lines]` |
| What it did earlier | `history <pane> [lines]` |
| Send it an instruction | `send <pane> "<message>"` |
| Wait until it finishes a turn | `wait-idle <pane> [secs]` (run in background for long waits) |

Status `idle+bg(1 subagent)` means the main turn ended but background sub-agents are still working — it isn't finished. `wait-idle` only waits for the main turn.

Pane ids look like `%28`; the title column names the agent (e.g. `OC | WhatsApp support inbox coordinator`).

## Which channel to use

- **Claude session** (program shows a Claude version, title `✳ <name>`): use the `SendMessage` tool with its name from `ListAgents` — it can reply. Don't type into its pane.
- **opencode / Codex / anything else**: `send` types into its prompt as if the user typed it. It cannot reply to you; read its pane afterwards.

## Message recipe (every `send`)

1. First words: `From the Claude coordinator (<your task>):` — the agent must know it isn't the user.
2. The fact or instruction, concrete: commit SHAs, file paths, what to keep intact, what to do next.
3. The rules that bind it: never commit/push, never run migrations, never run tests (unless the user said otherwise).
4. What to report back and in what shape, e.g. `print a one-line status: phase, files changed, blockers`.

Then `read` the pane a few seconds later to confirm it was received (message visible, agent thinking).

## Authority

- Reading panes is always fine.
- Sending is fine when the user asked you to manage/instruct that agent, or to pass on something they told you. Relay the user's intent; don't invent new scope for the other agent.
- Never send Esc, Ctrl-C, `/clear`, model switches or kill commands to another pane unless the user asked for exactly that.
- Never paste secrets (tokens, passwords) into a pane unless the user gave them for that purpose.

## Shared working tree — coordination

- Before editing files another agent may touch, `read` its pane and `git status` to see what it owns. Tell it which files you are about to edit, and avoid the files it is editing.
- Before committing, the other agent's uncommitted work is in the same files. Stage only your hunks (build a filtered copy and `git update-index --cacheinfo`), and never `git stash`/`checkout`/`reset` while it is running — it writes during the operation and the pop conflicts.
- A typecheck run while another agent is mid-edit reports its half-written code; check error locations before blaming your change.

## Common mistakes

| Mistake | Fix |
|---|---|
| Typing into a Claude session's pane | Use `SendMessage` |
| Message without sender line → agent treats it as the user's new task | Always start with the `From the Claude coordinator` line |
| Assuming it acted on the message | `read` the pane after sending; `wait-idle` then `read` for results |
| Polling with repeated `read` calls | `wait-idle` in the background, then one `read` |
| Stash/reset during the other agent's run | Stage selectively instead |
