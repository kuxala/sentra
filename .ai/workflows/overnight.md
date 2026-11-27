# Overnight delegated workflow

- The coordinator owns architecture, dependency ordering, conflict prevention, and final integration.
- Give each worker a bounded slice: exact inputs, files, required patterns, acceptance criteria, tests, and “do not reinterpret; report ambiguity.”
- Parallelize only independent slices. Assign one integration owner for shared contracts.
- Workers must preserve unrelated changes and report files touched plus checks run.
- After integration, inspect the combined diff and run the complete validation matrix.
- Do not claim completion from worker reports alone; verify the integrated tree.
