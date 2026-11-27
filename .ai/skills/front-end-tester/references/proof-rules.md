# Behavioral proof rules — UI tests

A test is accepted only if it would fail when the behavior under test is broken or removed. Reject tests that violate any applicable rule.

## Async and errors

1. Never use absence as the first async assertion after render or a request; the element is also absent while loading. Wait for positive evidence, then assert.
2. Every failed request asserts a real user-visible error affordance: message, toast, error boundary, retry control, or redirect. "Success content did not render" also describes a crash.
3. If the page has no error UI, do not write an absence test — mark the product gap and report it.
4. Loading tests use a deferred response: assert the loading state, resolve, then assert the final state.
5. No arbitrary delays. Waiting callbacks contain assertions only — never clicks, typing, or selection.
6. Empty-state tests await a successful empty response before asserting the empty state.
7. A test finishes only after request-driven completion has been positively observed.

## Mutations and requests

8. Mutation tests assert the exact request path, method, payload, visible feedback, and final user-visible state.
9. Mutation mocks model the state transition; never refetch the unchanged pre-mutation fixture. Deleted entities disappear, created ones appear, updated values show after the mutation settles.
10. Server-driven search, filter, sort, and pagination assert the outgoing request parameters. A changed UI proves the mock responded, not that the app asked correctly. A filter selector no test uses signals a missing test.
11. Never stop at "the endpoint was called" — assert the user-visible consequence. Never stop at "it navigated" — when tracking or a mutation is the behavior, assert that request went out.
12. Test realistic status and application error codes that the production error path handles.

## Data and expectations

13. Seed the states the behavior operates on: existing rows to edit or delete, multiple items to compare, boundary values.
14. Fixtures are valid for the real contract; an invalid value silently drives a different path.
15. Expected values are independent literals. Never derive them with the component's own formatting or calculation, and never echo them straight from the mock.
16. Threshold-driven presentation (color, label, badge) is asserted on both sides of each boundary.
17. Use generated unique values. Never hardcode ids or emails that collide across runs.

## Structure

18. One dense smoke test per page for initial render; prove every other element through the flow that uses it. Assertions sharing arrange and act belong in one test.
19. Query through the project's selector layer or accessible roles and labels. Add test ids only when no role, label, or unique text exists.
20. Mock at the network boundary with the project's shared handlers; do not module-mock the code under test.
21. Assert user-visible behavior, not implementation details.

## Honesty

22. Test the page's reason to exist, not only adjacent flows.
23. No redundant tests: the same arrange, act, and assertion target means delete one.
24. Never bless a bug. Code that contradicts a requirement is a finding, not a design decision to settle in the code's favor. Mark it in the spec, assert the requirement or omit the assertion, and list it in the report and pull-request body.
25. Mutation check before accepting: temporarily break the targeted behavior, request URL, method, or payload and confirm the test fails.
