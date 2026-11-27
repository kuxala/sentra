---
name: debug
description: Investigate a bug, test failure, or unexpected behavior to its root cause before changing code. Use for "why is X broken", "debug this", wrong or missing data, unexpected 4xx or 5xx responses, stale UI, or a fix that did not hold.
---

# Debug

Do not propose a fix before the root cause is understood.

1. Check known patterns first — the project's known-issues list, then these cross-layer classics:
   - field missing in a response: the data-access selection omits it;
   - mutation succeeds but the list is stale: missing or wrong cache invalidation or key;
   - denied where access is expected, or visible to one role only: permission scope or scope filter;
   - validation error on valid input: contract too strict or wrong coercion;
   - column or enum does not exist: migration not applied, or drift;
   - property of undefined: optional relation not loaded;
   - render loop: unstable dependency;
   - raw translation key shown: missing key or wrong namespace.
2. Check recent changes in the affected area; a commit that correlates with onset is the hypothesis.
3. Otherwise classify — data flow, backend, frontend, database, permissions, or type/build — and trace the real path end to end. For data flow, trace both sides in parallel (endpoint, service, data access; component, hook, client), then find where the expected and actual shapes diverge.
4. State the hypothesis and its evidence. With low confidence, hold two or three competing hypotheses and test each; drop one after two failed checks.
5. Make the minimal fix at the root cause, check every caller of anything modified, and read the governing pattern first.
6. Verify the original symptom is resolved, not silenced: reproduce before and after, then run typecheck and lint for the affected area.

Never change code to "see if it works", widen a type or remove a check to silence an error, patch downstream of an upstream cause, or modify a shared method without checking its callers. Add recurring causes to the project's known-issues list.
