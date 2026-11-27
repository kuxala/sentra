# 01 — Workflow

Do the steps in order. Do not draft files until discovery is done.

## Step 1 — Nail down the technical requirements (discovery)

This is a technical discovery — architecture, data, and contracts, not product copy. If the user provides a PRD or spec, use it as read-only input; never edit or manage it.

1. **Scout first, read-only.** Use inexpensive exploration agents to learn the real anchors before asking anything:
   - which models and fields already exist versus must be added — verify in the schema, never assume;
   - the host surface where the feature plugs in, and one representative existing resource's full stack to mirror;
   - which project patterns govern the files that will be touched.
2. **Ask, grounded in what exists.** At most four questions per turn, iterating across turns until no important uncertainty remains. Cover:
   - **Data model** — entities and fields to add versus reuse.
   - **Contract** — endpoints, request and response shapes, error cases.
   - **Logic** — the core algorithm and rules, edge cases, determinism, idempotency, re-run behavior.
   - **Triggers and eligibility** — what starts the flow, who or what qualifies.
   - **Conflicts** — contradictions between any provided spec and designs: X says A, Y says B — which wins?
3. **Critical-assessment pass.** Before drafting, name the technical flaws, gaps, and risks (strictness versus leftovers, cross-cutting conflicts, scaling, data availability) as a final round of questions so the user can refine.

## Step 2 — Decide layering, then write `index.md`

Slice by architectural layer, not feature area. Default layering:

1. Data model and migration — edit the schema only; never run the migration, the user runs it.
2. Shared contract — request and response types, validation, and error codes that both backend and frontend import. Its own phase.
3. Backend logic — data access, pure algorithm, and service. The actual logic.
4. API — transport, module registration, and permissions. Thin; delegates to the service.
5. Frontend — API client, then pages and components.

Merge or split to land four to six phases: fewer for small features, more only when a layer is genuinely large. Put shared and foundational touchpoints first so parallel agents do not collide.

Write `index.md` from the template in `02-templates.md`. It must include the parallel-execution section from `03-parallel-execution.md`.

## Step 3 — Write the phase docs `pN.md`

One file per phase, from the phase template in `02-templates.md`. Hard rules:

- No code snippets. Models, fields, and endpoints go in prose or tables, never code blocks.
- Every phase lists the exact files to create or modify and the patterns to read before editing (see `04-pattern-catalog.md`).
- Group the phase's files by independent slice so an executing agent can split it (see `03-parallel-execution.md`, intra-phase delegation).
- Every phase has: dependencies, the skill to invoke if any, the tests to write with their test pattern, acceptance criteria including the project's check or typecheck command, and out-of-scope.

## Step 4 — Cleanup (only when the user asks)

The plan docs are disposable scaffolding.

- Delete the entire `docs/<feature-slug>/` plan folder — `index.md` and every `pN.md`.
- Never delete input or source files this skill did not generate (specs, PRDs, code).
- If unsure which files are plans versus inputs, confirm the paths before deleting.
