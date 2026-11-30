---
name: writing-qa-walkthroughs
description: Write QA documentation, a test plan, or a step-by-step walkthrough for a large feature area that an agent or human will execute against the running app. Use for "write QA docs for X", "document how to test X end to end", "QA plan from the admin's perspective", or "walk through every critical feature of X". Produces a dependency-ordered set of Do/Expect docs grounded in the live environment, not in the spec.
---

# Writing QA Walkthroughs

Turn a feature spec into a set of documents someone can execute against the real running app, seat by seat, without knowing the codebase.

**Core principle: the environment and the code are the source of truth. The spec is a claim about them.** A walkthrough written from a spec tells the operator to click things that do not exist and to expect states the code never produces. Every step you write must be traceable to a file you read or a command you ran.

## When to use

- A feature area is large enough that one document would be unreadable (10+ screens, several roles).
- The output must be executable by someone else — an agent driving a browser, a QA person, a PM.
- The user wants "how do I actually use this", not "what does this do".

**Do not use for:** a regression suite for specific commits (write a targeted plan instead), API reference docs, or a single-screen feature that fits in one page.

## The Iron Law

```
NO STEP WITHOUT A VERIFIED SOURCE
```

Every route, button label, field name, database column, error code and environment variable in the finished docs was read from a file or a live query. Not remembered, not inferred from the spec, not assumed from convention. If you could not verify it, it goes in the doc's **Unverified** list — not in a step.

## Workflow

### 1. Read the spec, then stop trusting it

Read the spec end to end for the mental model and vocabulary. Then treat every one of its claims as unverified until you find the code. Expect roughly a fifth of a mature spec to be aspirational.

### 2. Verify the environment BEFORE writing or delegating anything

This is the highest-value hour and the easiest to skip. Establish, by running commands:

- **Which processes actually run.** Read the start script. A scheduled job that isn't started is a whole chapter of the doc that would have been fiction.
- **Whether outbound delivery is real.** Dry-run flags, sandbox versus production credentials, allow-lists.
- **Which config value actually wins.** Duplicate keys, precedence, first-versus-last-write.
- **Which test target makes the flow work end to end.** Intersect the constraints (this provider only routes to that region; that tenant has no site mapping) and pick the one combination where every channel functions. State why.
- **What the seed data actually contains.** Roles, scopes, accounts, and which of them can even log in.

Write the findings into a **shared brief** file. This is the artifact everything else depends on.

### 3. Split by dependency, not by topic

Order the docs so each one can assume the previous passed. Setup first, teardown-sensitive and destructive operations last. One doc per stage; a doc over about 70 KB should have been two.

Give each doc a numbered filename and write the index doc yourself — it carries the run order, the safety rules and any fill-in values.

### 4. Delegate one doc per agent, in parallel, on the strongest model

Each agent's brief contains: the shared brief path, the exact file list to read before writing, the section list in order, the output path, the Do/Expect format, and "do not reinterpret; report back if ambiguous". Tell them explicitly to write **only** their one file and not to commit.

The agents will find things you did not. That is the point of using them, and it is why step 5 exists.

### 5. Run the corrections loop

When an agent reports a divergence: **verify it yourself**, then append it to the shared brief under a `CORRECTIONS` heading that says it overrides earlier text, and message every still-running agent. An unverified correction propagated to five agents is five docs to fix.

Agents that already finished must be sent back to revise **in place**. Do not patch their file yourself while they may still be writing it.

### 6. Reconcile before declaring done

- No placeholder tokens survive; real values are substituted.
- Index links resolve.
- No two docs give contradictory instructions for the same setup step.
- Staged, not committed — and only your files. Agents run broad `git add`; check `git status` and unstage what you did not create.
- Stale index entries: `AM` in `git status` means the staged copy is older than the working tree.

## Document format

Numbered steps, each with **Do** and **Expect**. Expect states the observable result — UI state, state-machine transition, response code — not a description of what should happen conceptually.

Every doc ends with two sections:

- **Unverified / assumptions** — what was read from source but never executed, and every judgement call.
- **Open questions** — spec-versus-code divergences and design questions for the user.

These two sections are deliverable content. Do not resolve them by guessing.

### State the evidence contract

Say in the doc what proof each step must produce — a screenshot of the readout, or the verbatim response code. The executing agent reports against the doc, so a doc that does not ask for proof gets assertions back. Give every step a stable scenario key and require screenshots named with it, so `qa-run-report` can link evidence to scenarios. Execution is `feature-tester`; evidence and findings during the run follow `qa-evidence-report`; the scripted multi-doc report is `qa-run-report`. This skill is the authoring half.

`/sentra` uses this skill via `sentra/agents/walkthrough.md`: docs live in `<repo>/.sentra/walkthroughs/`, and they are JSON only (`brief.json`, `index.json`, `NN-<slug>.json`), each step carrying its Do/Expect text plus the hand-step `actions` (or a manual reason) that the runner validates (`walkthrough validate`) and compiles into runner tests (`plan compile`).

### Destructive operations

Any doc that sends, deletes, publishes or charges gets a bold stop rule at the top and repeated before each such step, with a **verifiable precondition** — not "be careful" but "the readout must show exactly 1 recipient and it must be this seeded row; screenshot it before clicking".

## Rationalizations

| Excuse | Reality |
|---|---|
| "The spec says it works this way" | The spec is a claim. Read the enum. Roughly a fifth of a mature spec is aspirational. |
| "This is obviously how the form works" | Field labels are in the component file. Open it. |
| "I'll note the environment caveat later" | Later is after five agents wrote against it. Verify first. |
| "The agent said X, that's good enough" | Agents are wrong at the same rate you are. Verify before propagating. |
| "It's a doc, so nothing can break" | A doc telling someone to press Send on a live audience is production. |
| "The seed data probably matches the role prose" | Check the seed file. Scope in the data beats intent in the docs. |
| "I'll batch the corrections at the end" | Running agents are writing against the wrong facts right now. |

## Red flags — stop and verify

- You are about to write a route, label or column you did not read this session.
- You are describing spec behaviour you have not found in code.
- You are propagating a finding you did not check yourself.
- A doc says "should" or "would" instead of "does".
- You are about to declare done without reading `git status`.

## Why it is worth the hour

Applied to one large multi-role feature area, this produced seven docs and surfaced unimplemented spec sections, working APIs with no UI, and several likely bugs — including a double-submit and a role whose seeded scope was wider than documented. None of that is visible from the spec; all of it came from step 2 and the corrections loop.
