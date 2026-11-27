---
name: pr-comment-fixer
description: Use when fixing, addressing, or resolving GitHub PR review comments. Fetches unresolved review threads via `gh`, organizes them, and launches parallel agents to fix multiple comments efficiently.
---

# PR Comment Fixer

Fix unresolved GitHub PR review comments for the current branch.

## Workflow

### Step 1: Identify the PR

```bash
gh pr view --json number,url,headRefName
```

If no PR exists for the current branch, inform the user and stop.

### Step 2: Fetch unresolved review comments

```bash
gh pr view <number> --json reviews,comments
gh api repos/{owner}/{repo}/pulls/<number>/comments --paginate
```

Parse the response to extract unresolved comments. For each comment, capture:
- **file**: the file path the comment targets
- **line**: the line number
- **body**: the reviewer's comment text
- **author**: who left the comment
- **id**: the comment ID (for tracking)

### Step 3: Write tracking file

Create a tracking markdown file at `.claude/pr-comments-<number>.md` with all unresolved comments organized by file:

```markdown
# PR #<number> - Unresolved Review Comments

## Summary
- Total unresolved comments: X
- Files affected: Y

## Comments

### `path/to/file.ts`

- [ ] **Comment #1** (by @reviewer): "comment body..."
  - Line: 42
  - Action needed: <your interpretation of what needs to change>

### `path/to/other-file.ts`

- [ ] **Comment #2** (by @reviewer): "comment body..."
  - Line: 15
  - Action needed: <your interpretation of what needs to change>
```

### Step 4: Fix the comments

**If 4 or fewer comments:** Fix them sequentially yourself. For each comment:
1. Read the target file
2. Read the relevant pattern file if the change touches a layer with a pattern (controller, service, repository, etc.)
3. Apply the fix
4. Mark the comment as done in the tracking file

**If 5 or more comments:** Split comments into 3 roughly equal groups, grouped by file proximity (comments in the same file should go to the same agent when possible). Launch 3 parallel agents using the Task tool:

```
Use the Task tool 3 times in a single message with:
- subagent_type: "general-purpose"
- model: pick based on Agent Model Selection rules in `CLAUDE.md`
- prompt: Include the specific comments to fix, file paths, line numbers, and the reviewer's feedback. Tell each agent to read the relevant pattern files before making changes.
```

Each agent prompt should include:
1. The list of comments assigned to it (from the tracking file)
2. Instruction to read the file and relevant patterns before editing
3. Instruction to report back what was changed

### Step 5: Verify and report

After all fixes are applied (either by you or by agents):
1. Run the validation commands in `AGENTS.md` to verify no type errors were introduced
2. Update the tracking file — check off completed items
3. Report to the user:
   - Which comments were fixed
   - Which comments need manual attention (if any)
   - Any questions about ambiguous reviewer feedback

## Important Rules

- **Never guess** what a reviewer means. If a comment is ambiguous, flag it for the user instead of making assumptions.
- **Read before edit** — always read the target file and relevant pattern before making changes.
- **Minimal changes** — only change what the reviewer asked for. Do not refactor surrounding code.
- **Group by file** when splitting across agents — this avoids merge conflicts from parallel edits to the same file.
- Delete the tracking file after all comments are resolved and the user confirms.
