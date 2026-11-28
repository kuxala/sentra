# Sentra - Claude Code Instructions

@AGENTS.md

## Claude Code Only

### Skills

Project skills load from `.claude/skills`. If one named in `AGENTS.md` is missing there, copy it from `.ai/skills`.

### Subagent Delegation

Follow `## Subagent Delegation` in `AGENTS.md`. Claude Code specifics:

- Skills load from `.claude/skills`. If one named in `AGENTS.md` is missing there, copy it from `.ai/skills`.
- Task tool: one `Task` call per slice, all in one message.
- `model`: `sonnet` default, `opus` strong tier, `haiku` read-only exploration only.
- Subagent agent type: `general-purpose` for code slices, `Explore` for read-only slices (never `Explore` on `opus`).
- If a `sonnet` result is rejected or thin, retry that slice on `opus` with the feedback quoted.
