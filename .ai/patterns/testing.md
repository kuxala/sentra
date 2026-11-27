# Testing and evidence

- Prioritize user flows and API boundaries that exercise real wiring and invariants.
- Unit-test dense pure logic where it gives faster diagnosis; avoid mocking away the behavior under test.
- Every regression test must fail for the original defect and assert the meaningful outcome.
- Cover success, denial, invalid input, empty state, retry/idempotence, and concurrency where relevant.
- A passing test does not prove migration, deployment, browser rendering, or external integration behavior.
- Record exact commands, exit status, environment, and untested paths.
- For visual QA, capture decisive evidence during the run and include viewport, route, action, expected, and actual behavior.
