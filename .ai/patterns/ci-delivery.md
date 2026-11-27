# CI and delivery

- CI should install immutably, use least privilege, cancel obsolete runs, and pin intentional tool versions.
- Match a CI run's commit SHA to the branch or PR head before diagnosing it.
- Classify failures by category and fix only confirmed regressions in scope.
- Run the narrow failing check first, then the affected package, then repository-wide gates.
- Generated artifacts must have an explicit ordered pipeline and a drift check.
- A release report states commit, checks, migrations, deployment status, smoke tests, rollback path, and unverified areas.
- Push, deploy, merge, force-update, and publish only with explicit authorization.
