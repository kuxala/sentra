# 02 — Templates

Copy these structures. Fill them with prose and tables — no code snippets in any plan file.

## Naming convention (decide once, use across all phases)

- Feature slug: kebab-case.
- Plan folder: `docs/<feature-slug>/`.
- Resource slug plus model and directory names: pick once in the index and reuse verbatim in every phase.

## `index.md` template

```text
# <Feature> — <Subscope> · Technical Implementation

Implementation plan for <one-line>. Scope = <...>. Out of scope = <...>.
Input (read-only, if provided): <spec or PRD path>.

## How to use these docs
- Each pN.md is a self-contained phase for one subagent.
- No code snippets — phases name files plus the patterns to read first.
- Read the pattern for a governed file type before editing it.

## Phases & ordering
| Phase | Title | Layer | Depends on |
(foundational and shared phases first; note which run in parallel)

## Naming convention
(resource slug, model names, directory paths, host surface)

## Parallel execution (subagent rules)
(paste the section from 03-parallel-execution.md — REQUIRED)

## Decisions (locked during discovery — do not re-derive)
(bullet the decisions so subagents do not re-litigate them)
```

## Phase `pN.md` template

```text
# PN — <Title>
**Layer:** <package or app> · **Depends on:** <phases> · **Blocks:** <phases>.

## Goal
One paragraph: what this phase delivers.

## Read first (mandatory)
- <pattern file> — <why>
- <one representative existing file to mirror>

## Skill to invoke
<skill name, if any>

## Files (grouped by independent slice)
### Slice A — <name>
- <path> — <what>
### Slice B — <name>
- <path> — <what>
(Grouping by slice lets the executor split the phase across sub-agents — see 03.)

## Responsibilities / Rules
Prose. Describe models, fields, endpoints, and logic. No code.

## Tests
- <test file path> — per <test pattern>

## Acceptance criteria
- [ ] ...
- [ ] project check / typecheck command passes

## Out of scope
```

## Default layer slicing

| Layer | Notes |
|---|---|
| Data model and migration | Foundational — run first; the user applies the migration |
| Shared contract (types, validation, errors) | Its own phase; backend and frontend import it |
| Backend logic (data access, algorithm, service) | The actual logic |
| API (transport, registration, permissions) | Thin; delegates to the service |
| Frontend (API client, then pages) | Client first, then pages |

Merge or split to four to six phases. Never bury the contract inside the API phase.

**Frontend API client path rule:** one folder per entity. When the frontend phase adds several entities, name a separate folder for each in the "Files" section. A folder may hold several files of the same entity, or tightly coupled variants sharing a root noun, but never unrelated entities under one feature or domain folder.
