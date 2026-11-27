# Statistics quick reference

## What is a unit?
One independent piece of evidence: a test example, a seed, a fold, a user. Ten runs with the same seed are one unit. 1,000 rows from 50 users are closer to 50 units than 1,000 (pseudoreplication) - resample by user.

## Which comparison
| Situation | Use |
|---|---|
| Two arms scored on the same examples or seeds | Paired bootstrap / sign-flip permutation (`compare_runs.py --paired`) |
| Two arms, different examples | Unpaired bootstrap / permutation (`compare_runs.py`) |
| Pass/fail on the same cases | Paired as above on 0/1 scores; only discordant cases carry information |
| More than two arms | Compare each to the baseline; multiply p-values by the number of comparisons (Bonferroni) or confirm the winner on held-out data |
| Metric is a ratio or a percentile (p95 latency, F1, AUC) | Bootstrap the whole metric over examples; do not average per-example values |

Bootstrap and permutation tests make no normality assumption, which is why the script uses them.

## How many units
- Rule of thumb for two unpaired arms at 80% power and 5% significance: `n per arm ~ 16 * sd^2 / delta^2`, where delta is the smallest effect worth detecting. For a pass rate p, `sd^2 = p(1-p)`: detecting 5 points near 70% needs about 16 * 0.21 / 0.0025 = 1,350 per arm; detecting 15 points needs about 150.
- Pairing usually cuts the requirement several-fold; estimate the sd of per-unit differences from a pilot of about 20 units.
- Seeds: 3 cannot reach p < 0.05 in a paired permutation test (minimum p = 0.25); 5 gives 0.0625; 6 or more are needed. With fewer, report the range and call it indicative.

## Reading the output
- CI excludes 0 and clears the smallest effect that matters: act.
- CI excludes 0 but is smaller than that: real, not worth it.
- CI includes 0: no detectable difference at this n. That is not proof of equality - state the largest effect the CI still allows.
- Significant but tiny n: fragile; replicate before building on it.

## Common ways to fool yourself
- Stopping the run when the difference looks good (peeking). Fix n in advance.
- Picking the metric, slice or subset after seeing results. Mark it exploratory.
- Reporting the best of k seeds or checkpoints as "the" result. Report mean and spread.
- Comparing a tuned candidate to an untuned baseline.
- Treating a difference smaller than run-to-run variation of the identical config as an effect. Always measure A-vs-A first.
