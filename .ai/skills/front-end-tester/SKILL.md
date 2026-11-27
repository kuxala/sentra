---
name: front-end-tester
description: Write or update page-level UI integration tests that prove user-visible behavior, using network-boundary mocks and stable selectors. Use for "write tests for X page", "FE test for X component", "form validation or interaction tests for X", or frontend test coverage requests.
---

# Front-End Tester

Read the project's test patterns and one sibling spec in the same app first; reuse its render helper, selector layer, mock handlers, and auth setup exactly. Read `references/proof-rules.md` before writing assertions.

1. Find the requirements: a linked PRD or spec, feature docs, or the pull request that introduced the page. Each business rule becomes a scenario. With none, say "no requirements found" and fall back to the tiers below.
2. Read the page fully: interactions, forms, data dependencies, navigation, role-conditional UI, and which elements are queryable by role, label, or text.
3. Map each API call to existing shared mocks and add missing handlers where sibling specs can reuse them. Add accessibility attributes or test ids to the component only where no role, label, or unique text exists.
4. Plan in priority order, record the plan, then proceed:
   - P0: requirement rules.
   - P1: the primary end-to-end user flow; an API error on that flow with visible feedback and recovery; a loading state that disables the action and then resolves.
   - P2: required-field validation, business-rule feedback from the API, role-conditional UI, empty state.
   - P3: boundary and format inputs, multi-step state preservation, double-submit, keyboard path.
5. Write page-level integration tests, not subcomponent unit tests. One dense smoke test covers initial render; everything else is proven through the flow that uses it.
6. Run the spec, then mutation-check: break the targeted behavior, request, or payload and confirm the test fails.
7. Report covered tiers, skipped scenarios, component changes, and a "Possible bugs surfaced" list.

A spec needs at least P1; never ship happy-path only. Never encode suspected-wrong behavior as expected: mark it, assert the requirement or omit the assertion, and report it. When running unattended, record the decision and a marker instead of blocking on a question.
