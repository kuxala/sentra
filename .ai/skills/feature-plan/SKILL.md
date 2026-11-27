---
name: feature-plan
description: Produce an implementation-ready feature plan grounded in the current repository. Use for cross-layer features, migrations, integrations, or work that will be delegated across multiple agents.
---

# Feature Plan

Read project instructions and relevant patterns. If `.ai/architecture/` exists, use it as the layering contract for new slices. Discover current behavior, adjacent examples, contracts, data model, tests, and deployment path.

Write: outcome and measurable acceptance criteria; non-goals; current behavior with file evidence; proposed boundaries and contracts; ordered slices with exact ownership and dependencies; data, permission, tenancy, external-effect, and rollback risks; a verification matrix separating static, unit, integration, migration, runtime, and visual proof; rollout and unresolved decisions.

For parallel delegation, keep slices disjoint and assign one owner to shared contracts and integration. Never hide uncertainty behind tasks such as “update backend.”
