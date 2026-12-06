---
name: qa-run-report
description: Build the local HTML report for a finished multi-doc QA run — QA walkthroughs executed by agents, overnight runs, or edge-case sweeps. Use when the user wants "the QA report", a page to review findings, bugs and screenshots quickly, or the report rebuilt after bug notes changed. Local file only; never published.
---

# QA Run Report

One `report.html` plus a sibling `<report>-images/` folder, readable in 5 s and on a phone (light/dark): a verdict line, a passed/total · elapsed · tokens line, a device line, bug cards (one screenshot, collapsible repro) or a single green "No bugs" line, "What was tested" per walkthrough, compact per-lane test lists, and a collapsed "Run details" table. Screenshots are embedded as small thumbnails; full-resolution WebP images sit in the images folder and load only when a lightbox opens. **The folder must travel with the HTML.** There is no separate screenshot gallery. The output looks the same every time because the bundled script and template build it from fixed inputs. **Don't hand-write HTML.**

The docs come from `writing-qa-walkthroughs`; the run is executed with `feature-tester` or `exploratory-qa`. Give executing agents the input contract below before the run, not after.

## Input contract

```
<ignored-dir>/qa-runs/<date>-<name>/     # scratch evidence during the run, never committed
  <doc-id>/findings.md                   # one folder per walkthrough doc, e.g. 01/, 02/, 03/
  <doc-id>/**/*.png                      # screenshots anywhere below the doc folder
<reports-folder>/<date>-<name>/          # the kept deliverable, outside the repository or in an ignored path
  report.config.json  report.html  README.md  findings-<doc-id>.md
```

- **`findings.md` has a `## Results` table:** `| ID | Status | Observed | Evidence |`. The first word of ID is the scenario key (`AS-01`, `PM-AS-2`, `TC-14 …`). Status starts with PASS / FAIL / SKIPPED / BLOCKED (bold allowed). If it mentions BUG or RISK, the row gets an orange edge.
- **Screenshot names contain the scenario key** (`01-AS-07-resumed.png`, `A-19-PM11-lost.png`, `tc-12-1-A.png`) **or sit in a folder named after it** (`TC-14-063806/`). Untagged images are not shown. Put this naming rule in every QA agent prompt.
- **Bug notes (optional)** are markdown notes `<bugsDir>/**/<prefix>N <title>.md`.
  - Frontmatter: `id`, `priority` (high / medium / low / none = not a bug), `status` (`fixed`, `deferred`, `not-applicable`, or open), `area`, `qa-severity`.
  - Body has `# ID: title` and `- **Defect:**`, `- **Scenario:**`, `- **Where:**`, `- **Note:**`, `- **Fix direction:**`, `- **Related:**`, `- **Found:**`.
  - A `> ` line becomes a banner.
  - Scenario links come from `<doc> <KEY>` text (e.g. `01 AS-15`) or from bare keys that exist in only one doc. Override with `refs: 01 AS-15, 03 TC-20` in the frontmatter.
  - With `bugIndex` set, the index line that links the bug as `[[<id> …]]` supplies its status chip: the text after the second `·` following the link (e.g. "fixed in branch").

## Steps

1. Create the report folder, copy `assets/report.config.example.json` there as `report.config.json`, and edit it. Paths may be absolute or relative to the config; set `runDir` (and `extraRuns[].dir`) to the scratch run folder and `out` to `report.html`. Fields:
   - `title`
   - `meta` (target, branch @ sha, how it was driven)
   - `verdict` (`title`, `tone` good or bad, `points`: 4–6 measured facts)
   - `headline` (optional; Sentra writes it): `verdict`, `tone` (good/warn/bad), `passed`, `total`, `elapsed`, `tokens`, `devices[]` ({device, passed, total}, shown as passed/total), `manual`, `testErrors`, `note` (one muted line), `tests` ({executionKey: {device, label, testError, reason}}; a `testError` row gets a grey "Test error" badge and its one-line reason, never a red FAIL) and `details[]` ({label, value}) for Run details. Without it the header is derived from the scenarios and `verdict.points` go into Run details.
   - `bugsNote`, `extraKpis`
   - `docs` (`id`, `name`, optional `findings`, `aliases`, `tagRules`)
   - `bugsDir` / `bugIdPrefix` / `bugIndex`
   - `extraRuns` (smoke runs to show in the gallery)
   - `prompt` (optional): `intro` sets the opening of each bug's **Copy fix prompt** text (repo path, branch, commit, which docs to read); `rules` (a list of lines) replaces the default task rules. The copied prompt holds the issue, repro, where, fix direction and related notes, with no images.

   Values may use `` `code` `` and `**bold**`.
   - `walkthroughs` (optional): renders a "What was tested" section between the overview and the bugs. Omit it and the report is built exactly as before. Shape: `{"docs": [...]}` (a bare array also works). Each doc has `code`, `title`, `state` (`reused` or `written`), `unverified[]`, `openQuestions[]` and `steps[]`. Each step has `key`, `title`, `intent`, `do`, `expect`, `evidence` (string or list of lines), `compiled`, `skipReason`, `destructive`, `precondition`, `manual`, `manualReason`, `retiredReason` (string or null) and `executions[]`; each execution has `executionKey`, `status` (PASS / FAIL / BLOCKED / SKIPPED) and `screenshots[]` (absolute paths, or relative to the config). The section counts real failures as "failed" and retired tests as "⚙ N test errors"; skipped steps read "Not run". It shows the verdict and embedded screenshots per execution, markers for manual, destructive (with precondition), destructive-skipped, skipped and retired steps, and ends each doc with its Unverified and Open questions. Walkthrough steps never change the KPIs, doc bars or screenshot gallery. A missing screenshot file prints a warning and shows a "screenshot missing" note; with `--reuse` the earlier embedded copy is used.
2. Build:
   ```bash
   python3 <this-skill-dir>/scripts/build_report.py <reports-folder>/<run>/report.config.json
   ```
   Needs `cwebp` or Pillow. Compressed images are cached in the system temp folder, so rebuilds are fast.
3. Read the script's output:
   - **"scenarios without screenshots"**: for each one, either confirm it really has none or fix the tagging. Use `aliases` (`{"PR-5a": ["PR-5"]}`, used only when no real key matches) or `tagRules` (`[{"match": "^C-39-", "key": "PM-08"}]`, always wins).
   - **"bugs without scenario refs"**: add `refs:` to that note.
4. Check it in a browser. Browser automation usually blocks `file://`, so serve the folder on localhost, then check: the header counts match the findings tables (bugs leave out `priority: none`), bugs have a screenshot, no horizontal scroll at 390px, and clicking a screenshot opens the lightbox. Stop the server afterwards.
5. Copy each `findings.md` next to the report as `findings-<doc-id>.md` (and the run README if any). Once the user has the report and agrees, delete the scratch run folder: every screenshot is kept in the report or its images folder, so nothing is lost and nothing large is left in the repo. After that, rebuild with `--reuse` (`build_report.py <config> --reuse`): it keeps the scenarios and screenshots already embedded in the report and refreshes only the config texts, template and bug notes.
6. Give the user the file path. Don't publish or upload it unless asked: it contains production-like data.

## Common mistakes

| Mistake | Fix |
|---|---|
| Agents write findings in a different table shape | Give agents the contract above before the run, not after |
| Totals copied from agent summaries | The script counts the tables; agent summaries miscount |
| An alias steals another key's images (`PR-5` matching `PR-5b`) | Aliases are a fallback; prefer exact keys in file names |
| Report shows stale bug priorities | Bug notes are read at build time; rebuild after editing them |
| A subagent can't write into the ignored run folder | Build the report from the main session |
| Screenshots left in the repo after the report exists | Delete the scratch run folder once the report is safely stored |
