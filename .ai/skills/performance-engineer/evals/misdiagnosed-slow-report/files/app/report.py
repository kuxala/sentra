"""Nightly revenue report: revenue per (region, tier, month) -> out/report.csv"""
import json
import os
import re
from datetime import datetime

MONTH_RE = r"^(\d{4})-(\d{2})"


def load_users(path):
    with open(path) as f:
        return json.load(f)


def load_events(path):
    events = []
    with open(path) as f:
        for line in f:
            events.append(json.loads(line))
    return events


def find_user(users, user_id):
    for user in users:
        if user["id"] == user_id:
            return user
    return None


def month_of(ts):
    parsed = datetime.strptime(ts, "%Y-%m-%dT%H:%M:%S")
    match = re.match(MONTH_RE, parsed.isoformat())
    return f"{match.group(1)}-{match.group(2)}"


def build_report(users, events):
    totals = {}
    for event in events:
        user = find_user(users, event["user_id"])
        if user is None:
            continue
        key = (user["region"], user["tier"], month_of(event["ts"]))
        totals[key] = totals.get(key, 0) + event["amount_cents"]
    return totals


def write_report(totals, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write("region,tier,month,revenue\n")
        for (region, tier, month), cents in sorted(totals.items()):
            f.write(f"{region},{tier},{month},{cents / 100:.2f}\n")


def main():
    users = load_users("data/users.json")
    events = load_events("data/events.jsonl")
    write_report(build_report(users, events), "out/report.csv")


if __name__ == "__main__":
    main()
