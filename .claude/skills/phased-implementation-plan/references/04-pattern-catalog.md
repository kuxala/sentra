# 04 — Pattern catalog

Each phase must reference the relevant pattern or patterns in its "Read first" section. The executing agent reads the pattern before editing any governed file — never skip this.

The source of truth is the project, not this file: build the catalog from the project's own pattern index (`.ai/AGENTS.md`, `.ai/patterns/`, `.ai/architecture/`, or whatever the repository's agent instructions list). If the project has no patterns for a file type, name one representative existing file to mirror instead.

Do not read all patterns upfront. Reference them on demand, per phase, by file type.

## Building the catalog

1. List the project's pattern files and what each governs.
2. Map every file type a phase will touch to its pattern — for example tests, backend transport, services, data access, shared contracts, frontend API client files, pages, forms, and routing.
3. Put only the patterns relevant to a phase in that phase's "Read first" list, each with a one-line reason.
4. Note placement rules that plans commonly break, such as one folder per entity for the frontend API client.

## Default mapping for projects using this kit

| Phase work | Read first |
|---|---|
| Schema, migrations, backfills | `.ai/patterns/database.md`, `.ai/architecture/03-schema.md` when present |
| Shared contracts and validation | `.ai/architecture/03-schema.md`, `.ai/architecture/04-convention.md` when present |
| Data access, services, transport | `.ai/patterns/architecture.md`, `.ai/architecture/01-backend.md` when present |
| Authorization, tenancy, secrets | `.ai/patterns/security.md` |
| Frontend client, pages, components | `.ai/patterns/frontend.md`, `.ai/architecture/02-frontend.md` when present |
| Tests | `.ai/patterns/testing.md` |
| Model calls, prompts, tools | `.ai/patterns/ai-systems.md` |
| CI and delivery changes | `.ai/patterns/ci-delivery.md` |

Extend the table with project-specific patterns; keep it in sync with the project's index rather than copying pattern content into the plan.
