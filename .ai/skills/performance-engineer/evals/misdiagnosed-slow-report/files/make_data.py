"""Regenerates data/users.json and data/events.jsonl (deterministic)."""
import json, random
random.seed(11)
users = [{"id": f"u{i:05d}", "region": random.choice(["eu", "us", "apac"]), "tier": random.choice(["free", "pro"])} for i in range(3000)]
random.shuffle(users)
json.dump(users, open("data/users.json", "w"))
with open("data/events.jsonl", "w") as f:
    for i in range(30000):
        f.write(json.dumps({"id": i, "user_id": f"u{random.randrange(3000):05d}",
                            "ts": f"2025-0{random.randint(1,9)}-{random.randint(10,28)}T{random.randint(10,23)}:{random.randint(10,59)}:00",
                            "amount_cents": random.randint(100, 90000), "meta": {"ua": "Mozilla/5.0 " * 6, "tags": ["a", "b", "c"] * 4}}) + "\n")
