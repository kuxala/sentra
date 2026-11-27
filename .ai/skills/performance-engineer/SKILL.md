---
name: performance-engineer
description: Profiles and fixes real performance problems - CPU, memory, GPU, disk and network I/O, database queries, latency (p50/p95/p99), throughput, concurrency, ML/LLM inference speed and infrastructure cost - by measuring first, locating the actual bottleneck, changing one thing at a time and benchmarking before and after. Use when something is slow, expensive, memory-hungry or does not scale; when asked to speed up, optimize, profile, benchmark, load test, reduce latency or cut cloud/GPU spend; or when the user proposes a rewrite, cache, queue, new database, more hardware, autoscaling or another architectural change for performance reasons - even if they are already sure what the cause is.
license: MIT
---

# Performance Engineer

The user's diagnosis is a hypothesis, and so is yours. Slow systems usually have one dominant bottleneck, and it is rarely where people expect. The loop is: measure, locate, change one thing, measure again. An architectural change is justified only by evidence that the current design, with its bottleneck removed, still cannot hit the target.

## Pick the mode, and say which

| Mode | When | Minimum |
|---|---|---|
| **Rapid** | Deadline today, or a small script/endpoint | Target, baseline (>=5 runs), one profile, fix the top item, re-measure, stop |
| **Rigorous** | Production service, recurring cost, or a decision about architecture or hardware | Full loop: ledger, scaling test, tail latency under load, cost per unit |
| **Advisory** | No access to run or measure the system | No invented numbers: ranked hypotheses, the cheapest measurement that confirms or kills each, and the evidence that would justify the proposed change |

## Workflow

1. **Set the target.** Metric, direction, threshold, workload and what must stay true: "p95 under 300 ms at 50 RPS", "nightly job under 10 min at production size", "under $2 per 1k requests", "output unchanged, memory under 2 GB". If the user gave none, propose one and continue. Without a target there is no stopping point and no way to tell a win from churn.
2. **Baseline before touching anything.** `python3 scripts/bench.py run --label before --runs 10 --warmup 2 --out before.json [--output-file <artifact>] -- <command>` (Rapid: 5 runs). If run-to-run variation exceeds about 5-10%, fix the measurement first - a noisy baseline makes every later number meaningless. On a machine you cannot quiet: raise `--runs`, take the before and after measurements back to back, and compare best runs and CPU time, which contention inflates least. One timing is an anecdote.
3. **Check scaling when production is bigger than the sample.** Measure at two or three input sizes (1x, 2x, 4x) and fit the growth. Extrapolate the *curve*, never the seconds: a quadratic step that is 60% of runtime on the sample is 99% of it at 40x.
4. **Classify, then profile.** `bench.py` prints CPU time against wall time: CPU-bound work needs a CPU profiler; a process that mostly waits needs I/O, lock, query or network tracing, and a CPU profile of it will mislead. For services check utilisation, saturation and errors per resource first. Tool selection by resource and ecosystem: `references/profiling-tools.md`.
5. **Attribute time to named segments.** List the top three with their share of the total. State the measured share of whatever the user suspected, so the diagnosis is confirmed or rejected with a number. A segment taking fraction p of the time caps the possible gain at 1/(1-p): leave anything under about 5-10% alone until the big items are gone.
6. **One change per experiment, cheapest class first:** stop doing the work (dead code, duplicate calls, N+1 queries) -> better algorithm or data structure -> batch, or cache with an invalidation plan -> concurrency -> configuration -> hardware -> architecture. Keep a ledger line per experiment. Two changes in one measurement cannot be attributed, and one of them may be costing you.
7. **Re-measure the same way.** Same command, input, machine and load; then `python3 scripts/bench.py compare before.json after.json`. Revert anything within noise - it added complexity for nothing. Confirm the output is still correct (hash, tests) and name any behaviour the optimisation removed, such as validation or ordering.
8. **Stop** when the target is met, when three experiments in a row land within noise, or when the profile is flat. Then report.

Services under load, percentiles and cost per unit: `references/latency-load-and-cost.md`. GPU, model training throughput or inference (batching, tokens/s, time to first token): `references/inference-and-gpu.md`.

## When an architectural change is on the table

Rewrite in another language, Redis, a queue and workers, Kubernetes autoscaling, a different database, more GPUs. Recommend it only when all four exist:

1. A profile showing the bottleneck is the thing the change addresses.
2. The cheap fix, measured, and still short of the target.
3. An expected gain with the arithmetic shown.
4. The costs named: new failure modes, operational load, money, migration time.

When one is missing, say which measurement is missing and how to get it, rather than building the thing or simply refusing. If the user wants the change for a non-performance reason, that is their call - say plainly that performance evidence does not support it and what it will cost.

## Rules that hold in every mode

- No optimisation without a before number; no claimed speedup without an after number taken the same way.
- Report medians with n and spread. "Faster" inside run-to-run noise is not faster.
- Measure on representative input. A benchmark that fits in cache or skips the slow path proves nothing about production.
- A profiler slows what it observes and distorts shares; use profiles to *locate*, wall-clock benchmarks to *quantify*.
- Label numbers: **Verified** (measured this session, command shown) · **Reported** (user, dashboard or vendor claim) · **Estimate** (derived, arithmetic shown) · **Unknown** (not measured, and what would measure it).

## Report contract

```markdown
# Performance: <system> - <one-line result, e.g. "11.8x faster (1.02 s -> 0.086 s median, n=10); target met">
Mode · target · workload · machine

## Bottleneck (measured)
| Segment | Share of time | Evidence |
Suspected cause "<user's hypothesis>": <measured share> -> confirmed | rejected

## Experiments
| # | Hypothesis | Change | Before | After | Speedup (95% CI) | Kept? |

## Verification
Output identical? Tests? Behaviour removed or changed by the optimisation?

## Scaling
Sizes measured, growth observed; projection to production size (Estimate, arithmetic shown)

## Not done, and what evidence would justify it
## Reproduce
Exact commands.
```

### Advisory mode shape

No ledger exists yet, so use this instead, and size it to the time the user has - if they have minutes, the whole answer is under about 350 words:

```markdown
**Say this:** <the position in two or three sentences, quotable>
**Why:** <the reported numbers that support it; arithmetic for any Estimate>
**Check first** (ranked): <hypothesis> -> <one cheap measurement> -> <what each result means>   (max 4)
**The change is justified when:** <the specific evidence>
**Cost:** <formula with the user's numbers; which price to look up and where>
```

## Resources

Paths are relative to this skill's directory.

- `scripts/bench.py` - `run` records wall time, CPU time, peak memory and an output hash over N runs; `compare` gives the speedup with a CI and says when it is noise or when outputs differ. Stdlib only; run it rather than hand-timing.
- `references/profiling-tools.md` - read when choosing how to profile CPU, memory, I/O, database or network in a given language.
- `references/latency-load-and-cost.md` - read for services: percentiles, load-test design, concurrency and queueing, cost per unit.
- `references/inference-and-gpu.md` - read for GPU utilisation, training throughput, or model/LLM inference latency and cost.
