---
name: qa-evidence-report
description: Collect screenshots and findings during a QA run, feature-tester session or bug hunt, then turn them into something a human can look at. Use for "build the report", "show me what works and what doesn't", "consolidate the evidence", or when several agents hunting bugs in parallel need one home for findings. Produces a full-resolution local HTML report and, on request, a size-capped shareable copy.
---

# QA Evidence & Report

Turn a QA run into two outputs: a **local HTML report** at full resolution and, when asked, a **shareable single-file copy** a colleague can open. Both are generated from two plain files that the run itself writes.

**Core principle: evidence is collected during the run, never reconstructed after it.** A PASS with no screenshot and no verbatim output is an assertion, not a result. Agents finish, their context is gone, and nobody can reproduce what they saw.

## When to use

- A `feature-tester` or QA-walkthrough run has produced findings that someone other than you will read.
- The user asks for a report or "what works and what doesn't".
- Multiple agents are hunting bugs in parallel and their findings need one home.

**Do not use for:** a single-file bug fix, unit-test output, or anything with no visual evidence. For a multi-doc walkthrough run that should get the scripted, uniform report, use `qa-run-report` and its input contract (one folder per doc with a `findings.md` results table) instead of the layout below.

## Where everything lives

Never write run artifacts to the repository root — they are large, numerous and not committable.

```
<ignored-dir>/qa-runs/<YYYY-MM-DD>-<area>/
  evidence/          # every screenshot, full resolution, never deleted
  bugs.md            # the live findings file, appended during the run
  run-report.md      # per-step PASS/FAIL/BLOCKED with proof, appended per doc
  report.html        # generated — the local deliverable
  build-report.py    # generated — rerun it after any edit to bugs.md
```

Confirm the folder is ignored by version control so nothing here can be committed by accident. Create it before dispatching any agent, and give every agent the absolute path.

## Evidence rules — put these in every agent prompt

- **Screenshot every step, not just failures.** One decisive frame per numbered step — the readout, the row, the toast, the error banner. Not intermediate navigation, not a photo essay.
- Name it `<run>-<doc>-<step>-<slug>.png` and **cite the filename in that step's report line**.
- Steps with no UI (SQL, API, shell) paste the **exact command and its verbatim output** as their proof.
- **Never delete the evidence directory.** It is the deliverable, not scratch.

## The live findings file

Agents append to `bugs.md` **the moment a bug is confirmed**, before moving to the next step — not in a batch at the end, which is where findings go to die when an agent runs out of context.

Fixed entry format, so it can be parsed into the report:

```
### BUG-<NN> — <one-line symptom>
- **Severity:** P1|P2|P3
- **Doc / step:** <e.g. 04 §5.3>
- **Repro:** <numbered, minimal>
- **Expected:** <what the doc says>
- **Actual:** <what happened> — `<METHOD /path>` → HTTP `<status>` code `<code verbatim>`
- **Root cause:** `<file>:<line>` — or "not pinned"
- **Evidence:** `evidence/<file>.png`
- **Status:** OPEN
```

P1 = data loss, wrong recipient, wrong audience, privilege escalation. P2 = operator-visible failure or wrong state, recoverable. P3 = cosmetic, latent, or documentation.

### Numbering with concurrent agents

```
grep '^### BUG-' bugs.md    →  take max + 1
```

**Before every append, every time.** Agents incrementing a local counter will collide as soon as two are filing at once. Append only; never rewrite the file, or one agent's write lands on another's.

## Two outputs, and why

| | Local `report.html` | Shareable copy |
|---|---|---|
| Images | `<img src="evidence/…">`, full resolution | embedded base64, downscaled |
| Size | unbounded | capped by the publishing surface; must be self-contained |
| Use | reading fine print | sharing with someone |

Build the shareable copy only when asked: it embeds production-like data and leaves the machine. Check the target's size cap first and measure before publishing rather than guessing. As a reference point, about 115 screenshots at roughly 1200 px wide and JPEG quality 58 came to about 11 MB of base64, which fits a 16 MB cap with headroom; 1440 px at quality 70 came to about 14 MB and left none. Base64 adds about a third to the byte size. Example measurement on macOS:

```bash
mkdir -p "$TMPDIR/thumbs"
for f in evidence/*.png; do b=$(basename "$f" .png)
  sips -Z 1200 -s format jpeg -s formatOptions 58 "$f" --out "$TMPDIR/thumbs/$b.jpg" >/dev/null 2>&1; done
python3 -c "import os,sys;d=sys.argv[1];t=sum(os.path.getsize(os.path.join(d,f)) for f in os.listdir(d));print(f'{t*1.34/1048576:.1f} MB base64')" "$TMPDIR/thumbs"
```

**Screenshots need a lightbox, not links.** Embedded images have no file to link to, and new-tab links may not resolve where the page is rendered. Make every thumbnail a `<button>` that opens a full-screen overlay showing the same `src`; close on click or Esc.

## Report structure — lead with what works

A findings list read alone says the system is broken. It usually is not. Order the page:

1. **Where it landed** — checks passed, then the severity split, then the headline successes.
2. **The documents** — per-doc pass/fail/blocked, each with its screenshots in a collapsible gallery.
3. **What works** — the strongest verified-by-driving results, with their step references.
4. **The findings** — severity-ordered, each with expected, actual, cause, and its proof inline.
5. **Not tested** — stated plainly, because an untested path is not a passing one.

Section 3 is not decoration. A stakeholder who sees only section 4 will conclude the feature failed when most checks passed.

## Rationalizations

| Excuse | Reality |
|---|---|
| "I'll take the screenshots at the end" | The agent's context is gone. So is the state it saw. |
| "It passed, so there's nothing to show" | A PASS with no evidence is an assertion. Screenshot it. |
| "I'll file the bugs when I finish the doc" | Agents get cut short. File on confirmation, always. |
| "My counter says the next bug is 14" | Another agent just took 14. Grep for max+1. |
| "Full resolution in the shared copy is nicer" | Over the size cap it does not publish at all. Measure. |
| "The report should focus on the bugs" | Then it reads as total failure. Lead with what works. |
| "Cleanup means deleting the screenshots" | They are the deliverable. Delete nothing. |

## Red flags — stop

- A step line with no screenshot filename and no pasted command output.
- Two entries in `bugs.md` with the same number.
- An `Evidence:` path that does not exist on disk.
- You are about to publish without checking the byte size, or without being asked.
- A severity assigned without asking "what does this cost the operator or the recipient?"
- You are reporting a finding an agent gave you that you did not verify yourself.

## Reclassify when the ground shifts

A finding is only as good as the environment it was found in. When the user explains that a config was deliberately set a certain way — test credentials, a stubbed domain, a seeded scope — **re-check the finding against that** and amend it in place: downgrade it, say why, and state what still survives. Append an `### AMENDMENT to BUG-<NN>` block rather than editing history. A bug report that quietly keeps withdrawn findings at their original severity is worse than one with fewer entries.
