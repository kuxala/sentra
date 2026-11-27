# LLM, prompt, RAG and agent evaluations

Read before comparing models, prompts, retrievers, rerankers or agent configurations.

## Minimum viable eval (Rapid mode, about 1-2 hours)
1. **Dataset**: 30-100 real cases drawn from logs or the user's labelled set, covering the failure modes that matter, each with an id. Freeze it before running anything. Hold back about a third if any prompt tuning will happen.
2. **Arms**: baseline (current system), candidate, plus a floor (no retrieval / bare prompt / cheapest model). Change one thing between baseline and candidate.
3. **Grader**: deterministic first (exact match, regex, schema validation, citation present, tool called). Use a model judge only for what code cannot check, with a binary pass/fail rubric per failure type - not a 1-10 score.
4. **Run both arms on the same cases** (paired), 2-3 repetitions each if sampling is on. Save raw outputs per case id.
5. **Score and compare** with `scripts/compare_runs.py --paired` on per-case scores. Read at least 10 disagreements by hand: they reveal grader bugs faster than any statistic.

## Noise floor for pass rates
Approximate 95% half-width of a single pass rate near 50% (worst case); it shrinks toward the extremes:

| cases x reps | +/- |
|---|---|
| 25 | 20 pts |
| 50 | 14 pts |
| 100 | 10 pts |
| 200 | 7 pts |
| 400 | 5 pts |
| 1000 | 3 pts |

A paired comparison on the same cases resolves smaller differences than this table suggests, because it only depends on the cases where the arms disagree. Rule of thumb for paired pass/fail: if the arms disagree on d cases, the winner must lead by more than about 2 x sqrt(d) of them. With 60 cases and 15 disagreements that is a 12-3 split or better - a 15-point gap; 11-4 is not enough. So with 60 cases, a 3-5 point difference is not resolvable. Say so before running, and offer the fix in cost order: more reps, more cases, a continuous metric (score per case in [0,1] instead of pass/fail).

## Model judges
- Use a different model family from the systems under test where possible; pin the judge snapshot id.
- Calibrate against human labels on 30-50 cases and report agreement as true-positive and true-negative rate, not one accuracy number. An uncalibrated judge yields advisory results only - label them that way.
- Blind the judge to which arm produced the output; randomise order for pairwise judging (position bias).
- A judge that is also one of the candidates favours itself.

## Things that silently invalidate the comparison
- Different context, system prompt, tools, temperature, max tokens or truncation between arms.
- Model alias moved between runs (log the model id returned in each response).
- Rate-limit and timeout failures scored as wrong answers.
- Prompt iterated against the same cases used for the final number.
- For RAG: gold passages missing from the index for one arm; chunking changed along with the reranker; answer graded without checking it is grounded in the retrieved text.
- For agents: flaky environment or tool errors; grade the end state, not the transcript style; run several trials per task because variance is high.

## What to report beyond quality
Latency (p50/p95) and cost per case, taken from API usage fields, for each arm. A 1-point quality gain at 3x cost is a different decision from a free one.

## Split of concerns for RAG
Measure retrieval and generation separately before measuring end to end: retrieval recall@k and MRR against labelled relevant passages; then answer correctness given the gold passages (generation ceiling); then end to end. This shows which stage a change actually moved.
