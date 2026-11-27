# Profile: monorepo and multiplatform

- Document package ownership, runtime boundaries, source-of-truth schemas, and cross-package import rules.
- Keep shared contracts small and dependency direction acyclic.
- Give each runtime isolated ports, storage, secrets, and logs for parallel development.
- CI should target affected packages but retain a full integration gate for release-critical paths.
- Coordinate concurrent agents with disjoint file ownership and explicit integration responsibility.
