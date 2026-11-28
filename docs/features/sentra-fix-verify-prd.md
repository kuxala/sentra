# Sentra run: fixing and verifying — PRD

Part 3 of 3. Part 1: [Sentra run](sentra-run-prd.md). Part 2: [Finding bugs](sentra-find-prd.md).

## Feature Purpose

In mode `fix`, every baseline-eligible bug receives a fix attempt in its own git worktree, and Sentra independently checks each proposed fix with before/after repros and regression scenarios, so the developer sees verified and unverified outcomes with evidence and controls applying them.

## List of Features

- **Fix eligibility.** Before dispatching any fix agent, Sentra starts an unpatched worktree at the preflight commit and runs each stable dev-app repro there under its original engine/profile revision, setup, condition trigger and disposable fixture state where applicable. Only a repro demonstrating the same defect on that baseline is eligible. Dirty and untracked source is never copied, stashed or committed. Dirty-only bugs, or bugs whose baseline cannot be established, stay open with an ineligibility reason and receive no fix agent. Source files and the recorded commit are checked for drift before fixing and before final verdict; affected results cannot be Verified.

- **Fix.** One agent per eligible bug works in its own git worktree, finds the root cause and makes the smallest change that removes it. At most two fix agents run concurrently; queued bugs start in ID order within the run budget. Fix agents never commit, push, upgrade dependencies or delete data. An agent that cannot find the root cause reports that instead of guessing. Bugs without a failing repro script get no fix agent.

- **Verify.** Sentra verifies each fix independently of its author on separate unpatched and patched instances of the recorded commit, with fresh browser/fixture state and identical engine, frozen profile settings, injection triggers and setup per check. Request matching is relative to each instance’s origin so a changed port cannot disable injection. Other bugs retain their own profiles. Missing or mismatched conditions make the result Unverified. The bug's unchanged repro must demonstrate the same defect before and expected behavior after. Every other authored repro must complete with a valid bug-present or bug-absent result on both instances and keep the same result; errors, timeouts and unstable outcomes never satisfy equality. Sentra also replays impacted scenarios on both instances: the bug's own scenarios must pass after, previously passing scenarios must remain passing, and other known failures must retain the same recorded defect. Missing, blocked or inconclusive checks make the verdict Unverified. Impact includes transitive source dependencies; changed shared files, incomplete mapping or an empty selection cause all scoped scenarios to be replayed. Verified means all required checks finished and no regression was observed in them, not proof about untested behavior. The report lists checks and exclusions. Each fix is verified alone; combinations of fixes are not verified. The developer's checkout and running app are never modified.

- **Handing over fixes.** Verified and Unverified fixes both stay in their worktrees. The final chat table and the report show each bug's verdict, and the chat shows the diff of each verified fix. Sentra never applies, merges or commits a fix; the developer decides.
