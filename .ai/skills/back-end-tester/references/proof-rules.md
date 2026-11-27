# Behavioral proof rules — API tests

A test is accepted only if it would fail when the behavior under test is broken or removed. Reject tests that violate any applicable rule.

## Assertions

1. A success status or acknowledgement never proves a side effect. Assert the persisted state, the downstream call, the emitted event, or the externally visible result.
2. Create, update, and delete tests read the resource back through the API and assert the exact persisted state; after delete, the read returns not-found.
3. Assert concrete contractual values against independent literals or fixtures. Existence checks (defined, non-empty, type-only) are not assertions. Never recompute the expectation with the production calculation.
4. Error tests assert the status and the specific error code, field, or distinguishing message — including on 401 and 403. A bare status passes when the wrong guard rejects for the wrong reason. If an error genuinely carries no code, say so in a one-line comment.
5. "Status is at least 400" is not an error assertion; it passes on a crash.
6. When two gates return the same status, assert the code or message that tells them apart.
7. Fire-and-forget handlers return before the work runs: wait for the scheduled work, then assert its effect.

## Data

8. Every id the handler looks up references deliberately seeded data. A random or nonexistent id turns the happy path into a silent no-op.
9. Seed the states the behavior operates on: existing rows to edit or delete, several distinguishable items, boundary values. An empty fixture only exercises the empty path.
10. Directly seeded data satisfies the same schema and invariants the API enforces; an invalid fixture drives a different path than the one under test.
11. Use generated unique values. Never hardcode ids or emails that collide across runs.
12. File-upload tests use realistic bytes, filename, MIME type, and multipart metadata for each claimed behavior.
13. Allowlist tests claiming full coverage derive cases from, or explicitly cover, every production entry.

## Authorization and scope

14. Distinguish missing authentication, wrong role, wrong ownership, and wrong permission scope wherever those gates exist. Never skip auth tests on a protected endpoint.
15. Ownership and tenant tests seed a competing resource owned by another user or scope and assert it cannot be read or mutated.

## Lists and repetition

16. List tests assert exact returned ids, values, and ordering from distinguishable fixtures.
17. Pagination tests use a non-zero offset or a later cursor and assert the exact page; a non-empty first page proves nothing.
18. Every supported search, filter, and sort parameter has a test that fails if the data layer ignores it.
19. Idempotency tests count or inspect side effects; repeated success responses do not prove idempotency.

## Isolation

20. No dependence on execution order, shared mutable state, or another test's cleanup. Create separate entities per group.
21. Cleanup deletes only records the suite created, by captured id or unique key. Never clean broadly by tenant, status, or type.
22. A test that modifies a pre-existing fixture captures and restores every changed field.
23. When spec files share one process, undo everything the spec changes even on failure: environment stubs, fake timers, extra app instances, module-level caches.

## Honesty

24. Test the endpoint's reason to exist, not only its periphery.
25. No redundant tests: the same arrange, act, and assertion target means delete one.
26. Never bless a bug. Code that contradicts a requirement is a finding, not a design decision to settle in the code's favor. Mark it in the spec, assert the requirement or omit the assertion, and list it in the report and pull-request body — a marker left only in the spec file is where findings die. A spec with zero markers is not evidence of a clean feature.
27. Mutation check before accepting: temporarily break the targeted service call, scope, persistence, route, or response mapping and confirm the test fails.
