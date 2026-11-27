---
name: feature-execute
description: Implement an approved feature plan safely across application layers. Use when asked to execute a plan, build a feature, or complete a scoped multi-file change with verification.
---

# Feature Execute

1. Confirm the plan against current code and repository status; preserve unrelated work.
2. Read required patterns, `.ai/architecture/` when present, and installed framework documentation.
3. Implement in dependency order: contracts, data, service/authorization, transport, client data, UI, tests.
4. Keep responsibilities distinct and surface ambiguity before lossy or externally consequential choices.
5. Run narrow checks after each slice, then the full validation matrix.
6. Inspect the integrated diff for missing wiring, duplicate logic, secrets, debug output, and unintended files.
7. Report files, acceptance criteria, exact checks, failures, untested paths, and rollout steps.

Never infer authority to push, deploy, merge, delete data, or message users.
