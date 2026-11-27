---
name: pr-review
description: Review a branch, pull request, or working-tree diff for correctness and production risk. Use when asked for code review, PR review, regression analysis, or whether a fix is actually correct.
---

# PR Review

1. Establish base/head and status. Match CI evidence to the exact head SHA.
2. Read the whole diff plus affected callers, contracts, migrations, and tests.
3. Trace changed invariants through authorization, tenancy, persistence, concurrency, retries, and failures.
4. Reproduce likely failures when safe; green checks do not replace behavioral analysis.
5. Report actionable findings with severity, file/line, concrete scenario, and why tests miss it.
6. Separate confirmed defects, questions, and residual testing gaps.

P1: data loss, security, or wrong recipient. P2: user-visible correctness failure. P3: latent or cosmetic debt. Do not fix code unless requested.
