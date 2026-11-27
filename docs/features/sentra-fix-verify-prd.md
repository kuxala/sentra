# Sentra run: fixing and verifying — PRD

Part 3 of 3. Part 1: [Sentra run](sentra-run-prd.md). Part 2: [Finding bugs](sentra-find-prd.md).

## Feature Purpose

In mode `fix`, every reproduced bug gets a fix written in its own git worktree, and Sentra itself proves each fix by running the bug's script before and after, so the developer gets only fixes with evidence and keeps full control of applying them.

## List of Features

- **Fix.** One agent per reproduced bug works in its own git worktree, finds the root cause and makes the smallest change that removes it. Fix agents never commit, push, upgrade dependencies or delete data. An agent that cannot find the root cause reports that instead of guessing. Bugs without a failing repro script get no fix agent.

- **Verify.** Sentra verifies each fix itself; the agent that wrote a fix never verifies it. Sentra starts the app from the fix's worktree on a free port and runs the bug's repro, which must now pass; every other repro, which must give the same result as before; and the scenarios that touch the changed files, which must still pass. A bug is Verified only when its repro failed before the fix, passes after it, and nothing else broke; otherwise it is Unverified, and its bug note records what was tried. The developer's own checkout and running app are never modified.

- **Handing over fixes.** Verified and Unverified fixes both stay in their worktrees. The final chat table and the report show each bug's verdict, and the chat shows the diff of each verified fix. Sentra never applies, merges or commits a fix; the developer decides.
