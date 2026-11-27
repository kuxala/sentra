#!/usr/bin/env python3
"""Compare two sets of scores: A (baseline) vs B (candidate). Standard library only.

  python3 compare_runs.py A.txt B.txt [--paired] [--lower-is-better]
                          [--min-effect 0.01] [--resamples 10000] [--seed 0]

Each file: one number per line, or a JSON list of numbers. A score is one unit of
evidence: one test example, one seed, one fold. Use --paired when line i of both files
is the same unit (same example, same seed) -- pairing removes shared variance and is
far more sensitive. Prints the difference (B - A), a bootstrap 95% CI, a permutation
p-value, and whether the sample can support a claim at all.
"""
import argparse
import json
import math
import random
import statistics
import sys


def load(path):
    text = open(path).read().strip()
    if text.startswith("["):
        return [float(v) for v in json.loads(text)]
    return [float(line.split(",")[-1]) for line in text.splitlines() if line.strip()]


def percentile(sorted_values, q):
    position = q * (len(sorted_values) - 1)
    low, high = math.floor(position), math.ceil(position)
    return sorted_values[low] + (sorted_values[high] - sorted_values[low]) * (position - low)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("a")
    parser.add_argument("b")
    parser.add_argument("--paired", action="store_true")
    parser.add_argument("--lower-is-better", action="store_true")
    parser.add_argument("--min-effect", type=float, default=None, help="smallest difference worth acting on, in score units")
    parser.add_argument("--resamples", type=int, default=10000)
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()

    a, b = load(args.a), load(args.b)
    rng = random.Random(args.seed)
    if args.paired and len(a) != len(b):
        sys.exit(f"--paired needs equal lengths, got {len(a)} and {len(b)}")
    if min(len(a), len(b)) < 2:
        sys.exit("need at least 2 scores per side; a single run cannot separate signal from noise")

    mean_a, mean_b = statistics.fmean(a), statistics.fmean(b)
    observed = mean_b - mean_a
    boots, extreme = [], 0
    if args.paired:
        diffs = [y - x for x, y in zip(a, b)]
        n = len(diffs)
        for _ in range(args.resamples):
            boots.append(statistics.fmean(rng.choices(diffs, k=n)))
            if abs(statistics.fmean(d if rng.random() < 0.5 else -d for d in diffs)) >= abs(observed) - 1e-12:
                extreme += 1
        min_p = 2 / (2 ** n)
    else:
        pooled, n_a = a + b, len(a)
        for _ in range(args.resamples):
            boots.append(statistics.fmean(rng.choices(b, k=len(b))) - statistics.fmean(rng.choices(a, k=n_a)))
            rng.shuffle(pooled)
            if abs(statistics.fmean(pooled[n_a:]) - statistics.fmean(pooled[:n_a])) >= abs(observed) - 1e-12:
                extreme += 1
        min_p = 2 / math.comb(len(pooled), n_a)
    boots.sort()
    low, high = percentile(boots, 0.025), percentile(boots, 0.975)
    p_value = max((extreme + 1) / (args.resamples + 1), min(1.0, min_p))

    better = (observed < 0) if args.lower_is_better else (observed > 0)
    print(f"A (baseline):  n={len(a)}  mean={mean_a:.4f}  sd={statistics.stdev(a):.4f}")
    print(f"B (candidate): n={len(b)}  mean={mean_b:.4f}  sd={statistics.stdev(b):.4f}")
    relative = f"  ({observed / mean_a:+.1%} relative)" if mean_a else ""
    print(f"difference B-A: {observed:+.4f}{relative}")
    print(f"95% bootstrap CI: [{low:+.4f}, {high:+.4f}]   permutation p={p_value:.4f}   design={'paired' if args.paired else 'unpaired'}")

    if set(a) | set(b) <= {0.0, 1.0}:
        floor = 1 / math.sqrt(min(len(a), len(b)))
        print(f"note: binary scores; rough noise floor on a pass rate is +/-{floor:.1%} at this n. Differences below that are not resolvable.")
    if min_p > 0.05:
        print(f"WARNING: with this n the smallest achievable p-value is {min_p:.3f}; no result here can be called significant. Add units (examples/seeds).")
    elif min(len(a), len(b)) < 10:
        print("caution: n<10, bootstrap CIs are optimistic at this size. Treat as indicative.")

    if low <= 0 <= high:
        verdict = "NO DETECTABLE DIFFERENCE (CI includes 0). Do not report B as better or worse."
    elif min_p > 0.05:
        verdict = (f"INDICATIVE ONLY: B scored {'better' if better else 'worse'} on this sample, "
                   "but n is too small for any significance claim. Report the direction and the range, then add units.")
    else:
        verdict = f"B is {'BETTER' if better else 'WORSE'} than A (CI excludes 0)."
        if args.min_effect is not None:
            edge = min(abs(low), abs(high))
            if not better:
                pass
            elif edge >= args.min_effect:
                verdict += f" Whole CI clears min-effect {args.min_effect}: practically meaningful."
            elif abs(observed) >= args.min_effect:
                verdict += f" Point estimate clears min-effect {args.min_effect} but the CI does not: likely real, size uncertain."
            else:
                verdict += f" Smaller than min-effect {args.min_effect}: real but not worth acting on."
    print("verdict:", verdict)


if __name__ == "__main__":
    main()
