#!/usr/bin/env python3
"""Cheap mechanical leakage checks on tabular data. Standard library only.

  python3 leakage_scan.py --train train.csv --test test.csv --target y [--group user_id] [--time ts]
  python3 leakage_scan.py --data all.csv --target y [--group user_id] [--time ts]

Reports: class balance and the majority-class baseline; rows duplicated across the
split; groups present on both sides; test rows that predate training rows; and any
single column that predicts the target suspiciously well on its own (a target proxy).
A clean scan is NOT proof of no leakage: it cannot know when a feature becomes
available relative to the prediction time. Check that by reading the data's provenance.
"""
import argparse
import csv
from collections import Counter, defaultdict


def read(path):
    with open(path, newline="") as handle:
        return list(csv.DictReader(handle))


def as_float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def single_feature_accuracy(rows, column, target):
    """Best accuracy reachable from this one column alone."""
    values = [row[column] for row in rows]
    labels = [row[target] for row in rows]
    distinct = set(values)
    numeric = [as_float(v) for v in values]
    if len(distinct) <= 30:
        by_value = defaultdict(Counter)
        for value, label in zip(values, labels):
            by_value[value][label] += 1
        return sum(c.most_common(1)[0][1] for c in by_value.values()) / len(rows), "categorical"
    if all(n is not None for n in numeric) and len(set(labels)) == 2:
        positive = sorted(set(labels))[1]
        pairs = sorted(zip(numeric, (label == positive for label in labels)))
        total_pos = sum(is_pos for _, is_pos in pairs)
        best, pos_left = max(total_pos, len(pairs) - total_pos), 0
        for index, (value, is_pos) in enumerate(pairs[:-1]):
            pos_left += is_pos
            if value == pairs[index + 1][0]:
                continue
            left = index + 1
            below_negative = (left - pos_left) + (total_pos - pos_left)
            best = max(best, below_negative, len(pairs) - below_negative)
        return best / len(pairs), "numeric threshold"
    return None, "skipped (high-cardinality or non-numeric)"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--train")
    parser.add_argument("--test")
    parser.add_argument("--data", help="single unsplit file")
    parser.add_argument("--target", required=True)
    parser.add_argument("--group", help="entity column that must not straddle the split (user, patient, document, session)")
    parser.add_argument("--time", help="timestamp/date column (must sort lexically or numerically)")
    args = parser.parse_args()
    if not (args.data or (args.train and args.test)):
        parser.error("give --data, or both --train and --test")

    train = read(args.data or args.train)
    test = read(args.test) if args.test else []
    rows = train + test
    features = [c for c in rows[0] if c not in (args.target, args.group, args.time)]
    flags = []

    balance = Counter(row[args.target] for row in rows)
    majority = balance.most_common(1)[0][1] / len(rows)
    print(f"rows={len(rows)}  target classes={dict(balance.most_common(6))}")
    print(f"majority-class baseline accuracy = {majority:.3f}   <- any model must beat this, not 0.5")
    if len(balance) == 2 and majority > 0.75:
        flags.append(f"imbalanced target ({majority:.0%} majority): accuracy is uninformative; use PR-AUC / recall@precision / F1 and report the baseline")

    if test:
        key = lambda row: tuple(row[c] for c in features)
        seen = set(map(key, train))
        dup = sum(key(row) in seen for row in test)
        print(f"test rows identical (all features) to a train row: {dup} / {len(test)} ({dup / len(test):.1%})")
        if dup:
            flags.append(f"{dup} duplicated rows across train/test: deduplicate before splitting")

    if args.group:
        sizes = Counter(row[args.group] for row in rows)
        multi = sum(1 for size in sizes.values() if size > 1)
        print(f"groups={len(sizes)}  groups with >1 row={multi} ({multi / len(sizes):.1%})")
        if test:
            train_groups = {row[args.group] for row in train}
            leaked = sum(row[args.group] in train_groups for row in test)
            print(f"test rows whose {args.group} also appears in train: {leaked} / {len(test)} ({leaked / len(test):.1%})")
            if leaked:
                flags.append(f"group leakage: {leaked / len(test):.0%} of test rows share {args.group} with train; split by group")
        elif multi:
            flags.append(f"{multi} {args.group} values have several rows: a random row split will leak; split by group")

    if args.time and test:
        parse = lambda v: as_float(v) if as_float(v) is not None else v
        latest_train = max(parse(row[args.time]) for row in train)
        early = sum(parse(row[args.time]) <= latest_train for row in test)
        print(f"test rows dated at or before the latest train row: {early} / {len(test)} ({early / len(test):.1%})")
        if early:
            flags.append("temporal overlap: the model is evaluated on the past relative to its training data; use a time-ordered split if it will predict the future")

    if len(balance) <= 20:
        print("\nsingle-column predictiveness (accuracy using that column alone):")
        headroom = 1 - majority
        for column in features:
            accuracy, how = single_feature_accuracy(rows, column, args.target)
            if accuracy is None:
                print(f"  {column:<28} {how}")
                continue
            captured = (accuracy - majority) / headroom if headroom else 0
            mark = "  <-- SUSPECT target proxy" if captured >= 0.5 else ""
            print(f"  {column:<28} {accuracy:.3f}  ({captured:+.0%} of headroom, {how}){mark}")
            if captured >= 0.5:
                flags.append(f"'{column}' alone reaches {accuracy:.3f} vs majority {majority:.3f}: verify it is known BEFORE prediction time and is not derived from the outcome")

    print("\nFLAGS:" if flags else "\nNo mechanical flags. Still verify feature availability at prediction time by hand.")
    for flag in flags:
        print(" -", flag)


if __name__ == "__main__":
    main()
