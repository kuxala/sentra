# 03 — Parallel execution (subagent rules)

This section must be pasted into every `index.md` so the plan can be executed by five to ten agents. Where the project's own agent instructions define delegation or model rules, those win.

## Rules

- **Sequence shared touchpoints first.** Foundational phases that edit shared files (schema, shared contract, routing) run and merge before the rest fan out. Never parallelize edits to the same shared file.
- **One subagent per independent phase or slice.** Independent slices launch as N agents in one message — never sequentially.
- **Split a big phase further (intra-phase delegation).** A phase is not capped at one agent. If it touches many files or has independent sub-slices, the agent executing it delegates to its own sub-agents — one per independent slice, in parallel — then integrates. Keep shared-file edits within the phase sequenced. This is why phase docs group files by slice.
- **Each subagent prompt includes:** its phase file or slice, the patterns to read, the skill to invoke with its content, input and output paths, success criteria, and the rule "do not reinterpret; report back if ambiguous".
- **Model selection — always explicit:**
  - smallest model: read-only exploration (search, summarize) only; never code generation;
  - default model: code generation, CRUD, refactors, tests, translations;
  - strongest model: cross-layer reasoning, debugging with no clear root cause, review, heavy planning.
- **Read the pattern before editing** any governed file — see `04-pattern-catalog.md`.
- **Escalation:** a thin or wrong slice from the default model is re-run on the strongest model with the feedback verbatim.

## Suggested wave order

```text
Wave 1 (parallel): P1 data model  +  P2 shared contract
        merge
Wave 2:            P3 backend logic
Wave 3:            P4 API
Wave 4:            P5 frontend         (may overlap Wave 3 once the contract is stable)
```

Inside any wave, a single large phase further fans out into sub-agents per slice.
