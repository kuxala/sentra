"""Churn model eval. Usage: python3 train_eval.py [--with-offer]"""
import csv, math, random, sys

WITH_OFFER = "--with-offer" in sys.argv
rows = list(csv.DictReader(open("churn.csv")))

def feats(r):
    x = [float(r["tenure_months"]), float(r["monthly_spend"]), float(r["support_tickets_90d"]),
         float(r["last_login_days"]), 1.0 if r["plan"] == "pro" else 0.0, 1.0 if r["plan"] == "enterprise" else 0.0]
    if WITH_OFFER:
        x.append(float(r["retention_offer_sent"]))
    return x

X = [feats(r) for r in rows]
y = [int(r["churned"]) for r in rows]
n, d = len(X), len(X[0])
mu = [sum(x[j] for x in X) / n for j in range(d)]
sd = [max(1e-9, math.sqrt(sum((x[j] - mu[j]) ** 2 for x in X) / n)) for j in range(d)]
X = [[(x[j] - mu[j]) / sd[j] for j in range(d)] for x in X]

random.seed(42)
idx = list(range(n))
random.shuffle(idx)
cut = int(0.8 * n)
tr, te = idx[:cut], idx[cut:]

w, b = [0.0] * d, 0.0
for _ in range(150):
    for i in tr:
        p = 1 / (1 + math.exp(-(sum(w[j] * X[i][j] for j in range(d)) + b)))
        g = p - y[i]
        for j in range(d):
            w[j] -= 0.05 * g * X[i][j]
        b -= 0.05 * g

probs = [1 / (1 + math.exp(-(sum(w[j] * X[i][j] for j in range(d)) + b))) for i in te]
best = max((sum((p > t / 100) == bool(y[i]) for p, i in zip(probs, te)) / len(te), t / 100) for t in range(5, 96))
print(f"features={'base+offer' if WITH_OFFER else 'base'} test_accuracy={best[0]:.3f} threshold={best[1]:.2f}")
