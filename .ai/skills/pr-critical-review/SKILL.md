---
name: pr-critical-review
description: Triage a branch diff and surface only critical issues — logic bugs, data loss, authorization gaps, calculation errors, and drift from the feature's requirements. Use for "critical review", "what could break in this branch", or a fast pre-merge risk pass; prints a P1 to P3 list and never posts to the pull request.
---

# PR Critical Review

Not a style or pattern review; use `pr-review` for a full review. Scope is what the diff introduced or worsened, measured from the merge base.

1. Diff against the merge base and classify files. Review high-signal changes: business logic, non-trivial data access (joins, aggregation, filters, transactions, raw SQL), schema and migrations, boundary validation, UI logic and flows, and authorization declarations. Ignore boilerplate wiring, generated files, lockfiles, translations, styles, tests, and pure formatting.
2. Anchor on intent: find the PRD, spec, or feature doc for the changed area and treat it as the specification. With none, say so and review against code invariants only — do not invent requirements.
3. Judge from the hunk when it is self-contained. Read the function, then the file, only when the hunk depends on state or calls outside it.
4. Hunt for:
   - correctness: wrong conditional, off-by-one, inverted boolean, missing await, unguarded empty result;
   - data loss: destructive migration, cascade change, nullability flip on a populated column, dropped enum still referenced;
   - authorization and scope: removed guard, widened scope, missing tenant filter, sensitive fields newly exposed;
   - money, scores, and counts: any calculation, ranking, aggregation, or pagination change;
   - regression: removed validation, dropped required UI, a flow that cannot complete;
   - races: concurrent mutation without a transaction, optimistic UI that can desync.
5. Output a header with counts per severity and whether a requirements anchor was found, then P1 to P3 entries: `[P1] imperative title — path:start-end`, followed by two to four sentences on what breaks, who is affected, and which intent or invariant it violates.

P1: data loss, authorization bypass, wrong calculations, broken core flow, or contradiction of a critical requirement. P2: regression, wrong logic in a real edge case, missing boundary validation. P3: narrower logic risk, real-impact performance, fragile invariant.

Exclude style, naming, type purity, and test gaps. If nothing is critical, say so — do not pad. Above roughly eight high-signal files, fan out one reviewer per coherent slice (keep a service with its data access), have each state uncertainty rather than drop or inflate findings, then deduplicate by location and root cause.
