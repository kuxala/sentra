---
name: back-end-tester
description: Write or update API and controller integration tests that prove behavior, not just status codes. Use for "write tests for X controller", "add spec for X endpoint", "auth or validation tests for X", "cover X with tests", or backend test coverage requests.
---

# Back-End Tester

Read the project's test patterns and one sibling spec in the same app first; reuse its harness, endpoint helpers, fixtures, and auth setup exactly. Read `references/proof-rules.md` before writing assertions.

1. Find the requirements: a linked PRD or spec, feature docs, or the pull request that introduced the file. Each business rule becomes a scenario. With none, say "no requirements found" and fall back to the tiers below.
2. Read the controller fully: every endpoint, method, path, request and response contract, guard, error code, and service dependency.
3. Plan per endpoint in priority order, record the plan, then proceed:
   - P0: requirement rules — eligibility, state transitions, calculations, who can do what.
   - P1: happy path asserting concrete response values; missing authentication and wrong role or permission; for mutations, not-found plus read-back proof of persistence.
   - P2: required-field validation, business-rule error codes, ownership and tenant isolation against a competing resource.
   - P3: type, range, and enum boundaries; pagination, filtering, sorting.
4. Create data through public APIs with unique generated values. Touch the database directly only for cleanup, ids the API does not expose, or hierarchies outside the endpoint under test.
5. Write dense tests: assertions that share arrange and act belong in one test. Split only when setup, input, auth, or resource state differs.
6. Run the spec, then mutation-check: break the targeted behavior and confirm the test fails.
7. Report covered tiers, skipped scenarios, and a "Possible bugs surfaced" list with security findings first.

Every endpoint needs at least P1; never ship a spec covering only some endpoints' happy paths. Never encode suspected-wrong behavior as expected: mark it, assert the requirement or omit the assertion, and report it. When running unattended, record the decision and a marker instead of blocking on a question.
