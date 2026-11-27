---
name: experiment-engineer
description: Designs, audits and runs rigorous technical, ML and LLM experiments - baselines, evaluation scripts, data-leakage checks, model/prompt/config comparisons, statistical validation and benchmark reports - by trying to break the hypothesis instead of confirming it. Use when the user wants to know whether X beats Y, evaluate or benchmark a model, prompt, RAG pipeline, feature, algorithm or config, write an eval script or harness, run an A/B test or ablation, sanity-check a surprisingly good result, choose between models, or write up results - even when they only say "confirm this improvement", "is this significant", "which one is better" or "write the benchmark report".
license: MIT
---

# Experiment Engineer

A result that could not have come out the other way is not evidence. The job is to find out whether a claim survives contact with a fair test, then say exactly what the data supports. A request to "confirm" an improvement is a request to test it: restate it as a hypothesis with a way to fail.

## Pick the mode, and say which

| Mode | When | Minimum |
|---|---|---|
| **Rapid** | Hours not days, reversible low-stakes decision, or the user says quick | Steps 1-4, one honest re-run, a "Not checked" list |
| **Rigorous** | Result will be published, shipped, or used to pick a model/vendor; or time allows | All steps |

Never skip a check silently. In Rapid mode the skipped checks are named in the report, so the reader knows how much weight the number carries.

## Workflow

1. **Pin the claim before touching data.** Write down: hypothesis; the one primary metric and why it matches the real decision; the comparison (A vs B with everything else equal); the smallest effect worth acting on; the result that would refute it; what each outcome leads to. If results already exist, write this anyway and mark the analysis *post-hoc*, because criteria chosen after seeing numbers bend toward them.
2. **Reproduce the existing number.** Run the user's command unchanged. If it does not reproduce, stop and report that - everything downstream depends on it. If there is no number yet, only an impression ("looked better on ten examples"), record it as Reported and move on: the experiment you design replaces it.
3. **Add the floor and the ceiling.** Floor: the dumbest thing that could work (majority class, mean, random, previous production version, keyword/BM25, the bare prompt, no retrieval). Ceiling where cheap: oracle or reference answers, to prove the harness can detect a difference at all. A model that does not beat the floor has no skill, whatever its headline number.
4. **Hunt leakage and harness bugs before believing a gain.** For tabular data run `python3 scripts/leakage_scan.py --help`. A large jump from one feature or one change is a leak until its availability at prediction time is verified from the data's provenance, not from its name. Splits respect groups and time; preprocessing is fit on train only; thresholds, hyperparameters and prompts are chosen on validation, never test. Full list with a check for each: `references/leakage-checklist.md`.
5. **Run the corrected experiment - do not stop at critique.** Copy the harness, fix it, and produce the honest number for every arm, including the baseline. One change per comparison; same data, seeds and budget for both arms. A list of what is wrong without the corrected result leaves the user with nothing to show.
6. **Quantify uncertainty.** Get variation from at least 5 seeds or resamples (Rapid: 3, labelled indicative) or by bootstrapping test examples; pair the arms on the same examples or seeds whenever possible. Then `python3 scripts/compare_runs.py A.txt B.txt --paired --min-effect <x>`. Report effect size with a CI, not a bare p-value. If the noise floor is larger than the smallest effect worth acting on, say the experiment cannot answer the question and give the cheapest fix (more examples, then more reps, then a continuous metric). Sizing and test choice: `references/stats-quickref.md`.
7. **Try to break the result.** Run at least one check chosen to fail if the claim is false: shuffle the labels (score must collapse to the floor), ablate the suspect feature, change the seed or split, score a time-shifted or out-of-distribution slice. If k variants were tried, say so - the best of k needs confirmation on untouched data.
8. **Report** with the contract below.

LLM, prompt, RAG or agent evaluation (graders, judge calibration, noise floors for pass rates, model pinning): read `references/llm-evals.md` first.

## Rules that hold in both modes

- No "confirmed", "improves" or "significant" for a number with no baseline, no variance estimate, or a known leak. Write what the data supports instead.
- Null and negative results get the same prominence as wins. "No detectable difference at n=60" is a finding.
- Every reported number traces to a command and an output file. Keep eval code apart from results (`eval/` vs `runs/<id>/`).
- The original script and data stay untouched; fixes go in a copy so the delta is reviewable.
- Label every number: **Verified** (ran it this session, command shown) · **Reported** (someone's claim, not re-run) · **Estimate** (derived, arithmetic shown) · **Unknown** (not checked, and what would settle it).

## Report contract

```markdown
# <claim tested>: SUPPORTED | NOT SUPPORTED | REFUTED | INCONCLUSIVE
Mode: Rapid|Rigorous · date · code/data version

## Verdict
<=3 lines: what can be claimed today, what cannot, the next action.

## Setup
Hypothesis · primary metric (why) · smallest effect that matters · refutation criterion · pre-registered or post-hoc

## Results
| Arm | Metric (mean, 95% CI) | n units | vs floor | Status |
(floor baseline and every arm; same split, same metric)

## Threats found
| Threat | Evidence | Effect on the number | Fixed? |

## Attempts to break it
| Check | Expected if claim is true | Observed |

## Not checked / limits
## Reproduce
Exact commands and output paths.
```

When the user needed a confirmation and the result does not support one, lead with what they *can* truthfully present and the fastest path to a result that would hold up.

## Resources

Paths are relative to this skill's directory.

- `scripts/compare_runs.py` - bootstrap CI + permutation test for two score sets (one number per line or a JSON list per file; line i of each file is the same example or seed when `--paired`); says when n cannot support any claim. Run it, do not re-derive it. An arm with a known leak gets no verdict at all - report it as invalid.
- `scripts/leakage_scan.py` - majority baseline, cross-split duplicates, group and time overlap, single-column target proxies. CSV in, stdlib only.
- `references/leakage-checklist.md` - read when auditing any split, feature set or eval harness.
- `references/llm-evals.md` - read for any LLM/prompt/RAG/agent comparison.
- `references/stats-quickref.md` - read when choosing a test, sizing a sample, or comparing more than two arms.
