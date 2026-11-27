---
name: phased-implementation-plan
description: Break a feature into ordered, code-free phase documents sliced by architectural layer for parallel agent execution. Use for "write a plan for X", "phased implementation plan", "phase this out", "break X into phases", "plan and build X", or "implementation plan for X".
---

# Phased Implementation Plan

Produce a phased, code-free technical plan for a feature: `docs/<feature-slug>/index.md` plus ordered `p1.md` to `pN.md` phase docs, sliced by architectural layer and executed by parallel subagents. Plans never contain code — each phase names the files to touch and the project patterns to read first.

A provided PRD or spec is read-only input. This skill does not write, own, or manage PRDs; use `prd-writing` for that. For a single-document plan use `feature-plan`.

## Reference files

- `references/01-workflow.md` — the end-to-end process: discovery, index, phase docs, cleanup.
- `references/02-templates.md` — the `index.md` and phase-doc templates, naming, and layer slicing.
- `references/03-parallel-execution.md` — subagent and model rules plus intra-phase delegation; pasted into every index.
- `references/04-pattern-catalog.md` — how each phase references the project's patterns.

## Hard rules

- Do not draft files until discovery is done.
- No code snippets in any plan file. Describe models, fields, and endpoints in prose or tables and reference the pattern instead.
- Every phase lists the exact files to create or modify and the patterns to read before editing them.
- Shared and foundational files (schema, contract, routing) are sequenced first, then work fans out.
- The shared contract is its own phase — never buried inside the API phase.
- Frontend API client: one folder per entity. A phase adding N entities names N folders, never one grab-bag feature folder.
- Never run database migrations — not while planning, not while executing a phase. The data-model phase only edits the schema; phase docs say "user runs the migration".
- Decisions locked during discovery go in the index so executing agents do not re-litigate them.
