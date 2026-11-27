---
name: feature-tester
description: Verify a named user flow end-to-end in the real running app through a browser, with screenshot evidence. Use only when explicitly asked to "test the whole flow", "click through X", "verify the user can do X", "drive the app and check X works", or run several flows in parallel browsers.
---

# Feature Tester

Drive the actually-running app in a real browser to verify a user flow works, capturing screenshots as evidence. This tests behavior in the real app, not units — use `front-end-tester` or `back-end-tester` for spec files and `exploratory-qa` for open-ended bug hunts.

Invoke only when the user explicitly asks. It is interactive and depends on a live server.

## Modes

- **Sequential (default).** One agent drives one browser. Required for dependency chains such as create, verify, publish, then use.
- **Parallel (opt-in).** Triggered by "in parallel", "parallel agents", or "parallel tabs". Several independent flows run at once on isolated contexts of one shared browser — see `references/browser-setup.md`. A dependency chain stays sequential.

## Preconditions — verify all before driving

1. **Browser automation is connected.** Headed by default so the user can watch; headless on request. Setup and the headless switch are in `references/browser-setup.md`.
2. **The app is running.** Check each expected port and HTTP response; do not assume. If something is down, give the user the start command rather than guessing.
3. **Know the database and tenant.** Read the environment to learn which database the data lives in and which tenant, locale, or platform each host boots as.
4. **Match the flow to data that exists.** The account and seed data must exist in the tenant the app is booted as. If not, pick another account or switch the boot configuration — and restore it afterward.

Project facts — ports, start commands, tenant map, seed accounts, reference flows — live in `.ai/PROJECT.md` or the project's QA notes; `references/project-facts.md` is the template. If they are missing, discover them from seed sources and routers and offer to record them. Never copy passwords into reports or evidence.

## Workflow

1. Confirm the flow and test account with the user: URL, credentials source, expected steps. Pick the account and tenant that own the data.
2. Navigate to the start URL.
3. Take an accessibility snapshot before every action and act on its element references. References are regenerated after navigation or a major DOM change, so re-snapshot; never reuse stale ones.
4. Interact — click, type, fill form, select — each with the element reference and a human-readable description of the element.
5. Take a screenshot at each milestone as evidence.
6. Handle confirm and warning dialogs that appear mid-flow by re-snapshotting to find their buttons.
7. Report a step-to-result table that references the screenshots. Flag anything that did not match expectations as a bug to investigate with `debug`.

## Evidence — collect it during the run, never after

If anyone other than you will read the results, follow `qa-evidence-report`; it owns the folder layout, the findings-file format and the report build. The essentials:

- Write everything to an ignored run folder such as `<ignored-dir>/qa-runs/<YYYY-MM-DD>-<area>/`: `evidence/` for screenshots, `bugs.md` for findings, `run-report.md` for per-step results. Never write run artifacts to the repository root.
- Screenshot every step, not just failures — one decisive frame per step, named `<run>-<doc>-<step>-<slug>.png`, with the filename cited in that step's line. Steps with no UI paste the exact command and its verbatim output instead.
- File each bug the moment it is confirmed, before moving on. Read the current highest bug number and take the next one first — concurrent agents collide otherwise. Append only.
- Report, do not fix. Reading code to pin a root cause is expected; editing it is not.
- When executing walkthrough docs that will feed `qa-run-report`, follow its input contract instead: one folder per doc with a `findings.md` results table and screenshots named by scenario key.

## When the UI disagrees with expectations

- Data discrepancy: do not guess — query the API or database to see what the running server actually returns, and check which database the environment points at. Stale frontend data and wrong-database connections are common.
- Login fails: the account may not exist in the connected database. Verify before assuming a bug.
- Status shown instead of data: the feature may be time- or stage-gated or behind a flag. Check the gate before filing.
- Captcha or anti-automation blocks the flow: report it as an environment limitation, not a bug.

## Cleanup

Leave the app running unless asked to stop it. Close the browser session. Restore any environment or boot configuration changed for the run. In parallel mode each agent closes its own session, then the shared browser is stopped.

Keep the evidence — screenshots in the run folder are the deliverable, not scratch. Clear only the automation tool's working directory and stray screenshots left in the repository root, and never commit either.
