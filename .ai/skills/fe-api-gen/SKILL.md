---
name: fe-api-gen
description: Create or update the typed frontend API client layer for an entity from its contract schema — query keys, request client, network mocks, and data hooks. Use for "add API client for X", "wire up FE endpoints for X", "mock endpoint for X", "query key factory", or "query hooks for X".
---

# FE API Gen

Read the project's frontend data-layer patterns (`.ai/architecture/` when present) and one complete sibling entity first; mirror its file set, naming, and imports exactly.

1. Start from the entity's contract schema. List request and response types and infer operations. When a backend controller or route file exists, take method, path, and handler names from it instead of guessing from type names.
2. Determine the audience (for example admin versus consumer), the API instance each call uses, and whether tenant or app context belongs in requests and cache keys. Ask only when sibling code leaves it ambiguous.
3. Check which files exist to decide create versus update; summarize planned files, endpoints, and URLs; then proceed.
4. Generate in dependency order:
   - query keys: one typed key per read endpoint through the project's key factory, with parameters matching the request;
   - request client: one method per endpoint with contract types in and out, building URLs the way siblings do;
   - mocks: a response fixture, URL, and default success handler for every endpoint of the entity, exported for tests;
   - hooks: query hooks per read and mutation hooks per write, named by the project's convention.
5. On mutation success, update or invalidate through the key factory — every list the mutation affects — never through ad hoc string keys.
6. Keep one folder per entity. Do not group unrelated entities under a feature folder or add helpers outside the established pattern.
7. Typecheck the affected package and report files, endpoints, and assumptions.

Types come from the shared contract; never redeclare them in the client.
