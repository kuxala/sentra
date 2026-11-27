#!/usr/bin/env python3
"""Repeatable before/after benchmarking for any command. Standard library only.

  python3 bench.py run --label before --runs 10 --warmup 2 --out before.json \
        [--output-file out/report.csv] [--timeout 600] -- <command> [args...]
  python3 bench.py compare before.json after.json [--min-speedup 1.10]

run     Executes the command warmup+runs times; records wall time, child CPU time,
        peak RSS, and a hash of stdout (or of --output-file) so a behaviour change is
        caught, not just a speed change. Any non-zero exit aborts: failures are never timed.
compare Reports the median speedup with a bootstrap 95% CI and says plainly when the
        change is within run-to-run noise or when the outputs differ.

Measure both sides on the same machine, same input, same load, close together in time.
"""
import argparse
import hashlib
import json
import os
import platform
import random
import resource
import statistics
import subprocess
import sys
import time


def summarize(values):
    ordered = sorted(values)
    median = statistics.median(ordered)
    spread = statistics.stdev(ordered) if len(ordered) > 1 else 0.0
    return {"min": ordered[0], "median": median, "mean": statistics.fmean(ordered), "max": ordered[-1],
            "stdev": spread, "cv": spread / median if median else 0.0}


def run(args):
    if not args.command:
        sys.exit("give the command after --")
    wall, cpu, hashes, peak_rss = [], [], set(), 0
    for index in range(args.warmup + args.runs):
        before = resource.getrusage(resource.RUSAGE_CHILDREN)
        start = time.perf_counter()
        try:
            done = subprocess.run(args.command, capture_output=True, timeout=args.timeout)
        except subprocess.TimeoutExpired:
            sys.exit(f"run {index} exceeded --timeout {args.timeout}s; nothing recorded")
        elapsed = time.perf_counter() - start
        after = resource.getrusage(resource.RUSAGE_CHILDREN)
        if done.returncode != 0:
            sys.stderr.write(done.stderr.decode(errors="replace")[-2000:])
            sys.exit(f"run {index} exited {done.returncode}; refusing to time a failing command")
        if index < args.warmup:
            continue
        wall.append(elapsed)
        cpu.append((after.ru_utime - before.ru_utime) + (after.ru_stime - before.ru_stime))
        peak_rss = max(peak_rss, after.ru_maxrss)
        payload = open(args.output_file, "rb").read() if args.output_file else done.stdout
        hashes.add(hashlib.sha256(payload).hexdigest())
    rss_mb = peak_rss / (1024 * 1024 if sys.platform == "darwin" else 1024)
    result = {
        "label": args.label, "command": args.command, "runs": args.runs, "warmup": args.warmup,
        "wall_s": wall, "cpu_s": cpu, "wall": summarize(wall), "cpu": summarize(cpu),
        "peak_rss_mb_children_max": round(rss_mb, 1),
        "output_hashes": sorted(hashes), "output_source": args.output_file or "stdout",
        "host": {"platform": platform.platform(), "cpus": os.cpu_count(), "python": platform.python_version(),
                 "loadavg_1m": round(os.getloadavg()[0], 2), "recorded_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")},
    }
    with open(args.out, "w") as handle:
        json.dump(result, handle, indent=2)
    stats = result["wall"]
    print(f"[{args.label}] wall median={stats['median']:.4f}s min={stats['min']:.4f}s max={stats['max']:.4f}s "
          f"cv={stats['cv']:.1%} | cpu median={result['cpu']['median']:.4f}s | peak RSS~{rss_mb:.0f}MB | n={args.runs}")
    if result["cpu"]["median"] < 0.5 * stats["median"]:
        print("note: CPU time is under half of wall time -> the command mostly WAITS (I/O, network, locks, sleep). A CPU profiler will mislead; trace the waits.")
    elif result["cpu"]["median"] > 1.3 * stats["median"]:
        print("note: CPU time exceeds wall time -> work is already parallel across cores.")
    if stats["cv"] > 0.05:
        print(f"WARNING: run-to-run variation is {stats['cv']:.0%}. Quiet the machine or raise --runs before trusting small differences.")
    if len(hashes) > 1:
        print("WARNING: output differed between runs of the SAME command (non-deterministic output); the output check cannot guard correctness.")
    print(f"saved {args.out}")


def compare(args):
    before, after = (json.load(open(path)) for path in (args.before, args.after))
    a, b = before["wall_s"], after["wall_s"]
    speedup = statistics.median(a) / statistics.median(b)
    rng = random.Random(0)
    ratios = sorted(statistics.median(rng.choices(a, k=len(a))) / statistics.median(rng.choices(b, k=len(b))) for _ in range(5000))
    low, high = ratios[int(0.025 * len(ratios))], ratios[int(0.975 * len(ratios))]
    print(f"{before['label']}: median {statistics.median(a):.4f}s (n={len(a)}, cv={before['wall']['cv']:.1%})")
    print(f"{after['label']}: median {statistics.median(b):.4f}s (n={len(b)}, cv={after['wall']['cv']:.1%})")
    best_ratio = min(a) / min(b)
    noise = max(before["wall"]["cv"], after["wall"]["cv"])
    print(f"speedup: {speedup:.2f}x (medians)   95% CI [{low:.2f}x, {high:.2f}x]   best-run ratio {best_ratio:.2f}x   wall time {1 / speedup - 1:+.1%}")
    print(f"cpu time: {before['cpu']['median']:.4f}s -> {after['cpu']['median']:.4f}s   peak RSS: {before['peak_rss_mb_children_max']}MB -> {after['peak_rss_mb_children_max']}MB")
    if before["host"]["platform"] != after["host"]["platform"] or before["host"]["cpus"] != after["host"]["cpus"]:
        print("WARNING: measured on different hosts; the comparison is not valid.")
    same_output = before["output_hashes"] == after["output_hashes"] and len(before["output_hashes"]) == 1
    print("output: IDENTICAL" if same_output else "output: DIFFERS (or non-deterministic) -> prove equivalence another way before claiming a win")
    if noise > 0.10 and abs(best_ratio - 1) <= noise:
        print(f"verdict: INCONCLUSIVE. Run-to-run variation ({noise:.0%}) is as large as the difference between the best runs. "
              "Re-measure both sides back to back on a quiet machine with more runs.")
    elif low <= 1.0 <= high:
        print("verdict: WITHIN NOISE. No measurable change; do not report a speedup or a regression.")
    elif speedup < 1:
        print(f"verdict: REGRESSION ({1 / speedup:.2f}x slower).")
    elif low >= args.min_speedup:
        print(f"verdict: FASTER; even the CI lower bound clears {args.min_speedup:.2f}x.")
    else:
        print(f"verdict: FASTER, but the lower bound ({low:.2f}x) is below {args.min_speedup:.2f}x. Real, possibly not worth the complexity.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="mode", required=True)
    run_parser = sub.add_parser("run")
    run_parser.add_argument("--label", required=True)
    run_parser.add_argument("--runs", type=int, default=10)
    run_parser.add_argument("--warmup", type=int, default=1)
    run_parser.add_argument("--out", required=True)
    run_parser.add_argument("--output-file", help="hash this file after each run instead of stdout")
    run_parser.add_argument("--timeout", type=float, default=None)
    run_parser.add_argument("command", nargs=argparse.REMAINDER)
    compare_parser = sub.add_parser("compare")
    compare_parser.add_argument("before")
    compare_parser.add_argument("after")
    compare_parser.add_argument("--min-speedup", type=float, default=1.10)
    args = parser.parse_args()
    if args.mode == "run":
        if args.command and args.command[0] == "--":
            args.command = args.command[1:]
        run(args)
    else:
        compare(args)


if __name__ == "__main__":
    main()
