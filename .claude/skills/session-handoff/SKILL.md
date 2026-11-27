---
name: session-handoff
description: Use when the user wants to capture the current session's work into a handoff markdown file so it can be continued in a NEW session with full context. Triggers on "extract this conversation", "session handoff", "write a handoff", "handoff doc", "so I can continue in a new session", "save the state", "dump context to a file". Produces a scannable handoff doc covering what the task is, current code/git state, decisions, verified status, env facts, test data, known limitations, and next steps. Keeps the handoff LOCAL (untracked) by default — never commit or push it unless the user explicitly asks.
---

# Session Handoff

Write a single markdown file that lets a fresh session (or another dev) pick up exactly where this one left off — without re-reading the whole conversation.

## Output location & git rule (important)

- Default path: `.claude/handoffs/<feature-slug>-handoff.md` (unless the user names another). `.claude/` is gitignored in this repo, so a handoff there *cannot* be committed by accident — this is the safe default.
- **Keep it LOCAL.** A handoff is working scaffolding, not product documentation. Do NOT `git add`, commit, or push it unless the user explicitly says so.
- Only write to a tracked directory (e.g. `docs/implementation/`) if the user explicitly asks. There, the gitignore safety net is gone — if it accidentally lands in a commit, remove it (`git rm --cached <file>` + amend) and keep the file on disk.

## What to capture (scale sections to the work; drop empty ones)

Write for someone with zero conversation context. Be concrete — names, paths, IDs, commands — not vague summaries.

1. **Header** — one line on what the feature/task is + the git **branch** it lives on (and what it's rebased on).
2. **What it does now** — the current behavior/flow in a few numbered steps (the *current* design, not the history of how you got there).
3. **Files** — every file touched, grouped by package, each with a one-line "what". Mark NEW vs MODIFIED.
4. **Git state** — commits made, and crucially **what is committed vs still uncommitted** in the working tree. Note if the branch is pushed / has an open PR (with number/URL).
5. **Locked decisions** — the choices already made, so the next session doesn't re-litigate them.
6. **Verified working** — what was actually tested/confirmed (with how: job id, run, typecheck), vs what's assumed.
7. **Environment / infra facts** — non-obvious things needed to run it: DB name, start commands, ports, external services, auth/creds, model ids/regions, deploy gotchas. Convert "works on my machine" knowledge into explicit facts.
8. **Test data** — any seeded/planted data, how to select it (filters/keywords/ids), and whether backups exist (flag if backups are session-scoped and will vanish).
9. **Known limitations / open items** — honest gaps, edge cases, and anything half-done.
10. **Next steps** — the ordered list of what to do next, so the new session starts acting immediately.
11. **Open questions** — unresolved decisions that need the user.

## Style

- Tables for file lists, test matrices, and check results — they scan fast.
- Prefer exact identifiers (a model id, a database name, `PR #123`) over prose.
- Time-bound facts (dates, "current run") get absolute values, not "today".
- Keep it tight — a handoff nobody reads is useless. Cut history; keep state + next steps.

## After writing

Tell the user the path and that it's kept local (uncommitted). Do not push or commit it unless they ask.
