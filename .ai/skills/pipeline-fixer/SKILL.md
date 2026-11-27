---
name: pipeline-fixer
description: Diagnose and fix a failing CI pipeline deterministically. Use when CI, build, lint, typecheck, or tests fail on a branch or pull request.
---

# Pipeline Fixer

1. Identify branch/PR head and verify the run SHA matches. Wait if incomplete or stale.
2. Fetch failed logs and classify: install/build, lint, typecheck, unit, integration, browser, migration, deployment, or infrastructure.
3. Reproduce the narrow failure locally where possible.
4. Fix confirmed in-scope regressions only. Do not edit passing categories or call failures flaky without repeated evidence.
5. Run the narrow check, affected package gate, then relevant repository-wide gates.
6. If pushing is authorized, inspect scope, push safely, and verify the new run matches the new head.
7. Report resolved, unrelated, flaky, infrastructure, and blocked categories separately.

Classification follows the failed job names, not judgment: merge jobs of one category, and when delegating launch one agent per failing category in parallel with only that category's extracted errors. Above roughly twenty failures in a category, hand over the affected files rather than every trace.
