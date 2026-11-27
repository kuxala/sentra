# Sentra - Claude Code Instructions

@AGENTS.md

## Claude Code Only

### Skills

Project skills load from `.claude/skills`. If one named in `AGENTS.md` is missing there, copy it from `.ai/skills`.

### Subagent Delegation

- Check for a matching skill first. Put the skill's content and the pattern files to read in the subagent prompt.
- Always pass `model`:
  - `sonnet`: all coding tasks (default).
  - `opus`: reasoning across five or more files or several layers, ambiguous requirements, debugging with no obvious cause, reviews, test writing.
  - `haiku`: read-only exploration only. Never code generation.
- Send independent slices in parallel, in one message.
- If a `sonnet` result is rejected, retry on `opus` with the feedback quoted.
- Every subagent prompt states the files it owns and its success criteria, and tells the agent to report back when something is ambiguous instead of reinterpreting it.
