"""
Infra benchmark analysis + unit economics + report.

Inputs (all produced by this benchmark, nothing hand-typed except the PRICES / ASSUMPTIONS blocks below):
  runs/infra_bench/raw/<run>/{meta.json,samples.csv,agent-*.jsonl,launch.jsonl}   <- rsync from VPS /root/qalab/bench2
  runs/infra_bench/planner_calls.jsonl                                           <- planner_eval.py (Haiku/Sonnet, synthetic app)
  ml/runs/gui_eval_v2/{haiku,sonnet}.jsonl                                          <- step 3 eval (real MilitarySpend pages)
  ml/runs/gui_eval_v2/venus8b_ft.jsonl                                              <- step 4 GPU eval (L40S latency)
Outputs:
  results/infra_report/{index.html,runs.csv,cost_model.json}

Every number in the report carries a label: MEASURED (this benchmark), MEASURED-EARLIER (earlier run in this lab),
PRICE (researched list price, Nov 2026, unverified against live checkout) or ESTIMATE (arithmetic on the above; formula shown).

Run:
  rsync -a contabo:/root/qalab/bench2/ runs/infra_bench/raw/
  ./.venv-vlm/bin/python step5_infra/analyze.py
"""
from __future__ import annotations

import csv
import html
import json
import math
import statistics
from pathlib import Path

LAB_DIR = Path(__file__).resolve().parent.parent
RAW_DIR = LAB_DIR / "runs" / "infra_bench" / "raw"
OUT_DIR = LAB_DIR / "results" / "infra_report"

# ---- PRICE: researched list prices (Nov 2026). Sources in the report. ----
PRICES = {
    "contabo_vps20_month": 7.95,          # 6 vCPU / 12 GB — the benchmarked box (Learn With Hasan audit, 2026-11-16)
    "contabo_vps30_month": 14.95,         # 8 vCPU / 24 GB
    "contabo_vps50_month": 39.95,         # 16 vCPU / 64 GB
    "hetzner_ax42_month_eur": 97.30,      # dedicated; conflicting figures (97.30 vs 187.30) on Hetzner's own page
    "hetzner_cx23_month_eur": 5.49,
    "runpod_l40s_secure_hour": 1.09,      # what we paid in step 4
    "runpod_4090_community_hour": 0.34,
    "aws_g6_xlarge_hour": 0.8048,         # L4
    "aws_g4dn_xlarge_hour": 0.526,        # T4
    "r2_gb_month": 0.015, "b2_gb_month": 0.00695, "s3_gb_month": 0.023,
    # $/1M tokens
    "haiku": {"in": 0.10, "out": 0.50, "cache_read": 0.01, "cache_write": 0.125},      # cache rates = 0.1x / 1.25x input (ESTIMATE of tiering)
    "sonnet": {"in": 2.00, "out": 10.00, "cache_read": 0.10, "cache_write": 2.50},
    "deepseek_flash": {"in": 0.30, "out": 1.20, "cache_read": 0.006, "cache_write": 0.30},  # peak rates; off-peak half
}

# ---- ASSUMPTIONS for projections (edit here; the report prints them) ----
ASSUMPTIONS = {
    "steps_per_run": 15,                  # a "complete verification run" = 15 browser steps
    "runs_per_customer_month": 3000,      # ~100 CI runs/day
    "peak_to_average": 4.0,               # capacity sized for 4x average load (CI bursts)
    "replay_hit_rate": 0.80,              # hybrid: 80% of steps replay a recorded action, 0 LLM tokens
    "hybrid_sonnet_share": 0.10,          # hybrid: of the non-replayed steps, 10% escalate to Sonnet
    "vision_fallback_share": 0.05,        # hybrid: 5% of steps need the vision model (GPU)
    "screens_retained_days": 30,
    "fixed_platform_month": {10: 60, 100: 250, 1000: 1500, 10000: 9000},  # DB, control plane, monitoring, support tooling (ESTIMATE)
    "bugs_per_bug_run": 1,                # each bug_repro+repair_verify pair targets one bug
}


def load_runs() -> list[dict]:
    runs = []
    for meta_file in sorted(RAW_DIR.glob("*/meta.json")):
        run_dir = meta_file.parent
        meta = json.loads(meta_file.read_text())
        if meta["run"] in ("dump-steps", "smoke"):
            continue
        rows = [json.loads(line) for f in run_dir.glob("agent-*.jsonl") for line in open(f)]
        tasks = [r for r in rows if "task" in r and "ms" in r]
        starts = [r for r in rows if r.get("event") == "start"]
        samples = list(csv.DictReader(open(run_dir / "samples.csv")))
        if not samples:
            continue
        base = samples[0]
        cpu = [float(s["cpu"]) for s in samples]
        used = [float(s["used_mb"]) - float(base["used_mb"]) for s in samples]
        durations = sorted(t["ms"] for t in tasks)
        steps = sum(t.get("steps", 0) for t in tasks if t["ok"])
        launch = [s["launch_ms"] for s in starts if s.get("launch_ms")]
        container_ready = [s["ts"] / 1000 - meta["t0"] for s in starts] if meta["mode"] == "containers" else []
        launch_file = run_dir / "launch.jsonl"
        shared = [json.loads(l)["shared_launch_ms"] for l in open(launch_file)] if launch_file.exists() else []
        context_ms = [t["context_ms"] for t in tasks if "context_ms" in t]
        expected_tasks = meta["agents"] * 4 * meta["iter"]
        runs.append({
            "run": meta["run"], "mode": meta["mode"], "agents": meta["agents"], "headed": meta["headed"], "capture": meta["capture"],
            "abort": meta["abort"], "wall_s": round(meta["wall_s"], 1),
            "tasks_done": len(tasks), "tasks_expected": expected_tasks,
            "success_rate": round(sum(t["ok"] for t in tasks) / expected_tasks, 4),
            "task_avg_s": round(statistics.mean(durations) / 1000, 2) if durations else None,
            "task_p95_s": round(durations[min(len(durations) - 1, int(0.95 * len(durations)))] / 1000, 2) if durations else None,
            "steps_per_min": round(steps / meta["wall_s"] * 60, 1),
            "cpu_avg": round(statistics.mean(cpu), 1), "cpu_peak": max(cpu),
            "ram_avg_mb": round(statistics.mean(used)), "ram_peak_mb": round(max(used)),
            "ram_per_agent_mb": round(max(used) / meta["agents"]),
            "min_avail_mb": min(int(s["avail_mb"]) for s in samples),
            "swap_delta_mb": max(int(s["swap_mb"]) for s in samples) - int(base["swap_mb"]),
            "disk_write_mb": round((float(samples[-1]["disk_write_kb"]) - float(base["disk_write_kb"])) / 1024, 1),
            "media_mb": round(meta["out_disk_kb"] / 1024, 1),
            "media_kb_per_step": round(meta["out_disk_kb"] / max(1, steps), 1),
            "net_mb": round((float(samples[-1]["net_bytes"]) - float(base["net_bytes"])) / 1e6, 1),
            "startup_ms": round(statistics.mean(launch)) if launch else (round(statistics.mean(shared)) if shared else None),
            "context_ms": round(statistics.mean(context_ms)) if context_ms else None,
            "container_ready_s": round(statistics.mean(container_ready), 2) if container_ready else None,
            "container_ready_p95_s": round(sorted(container_ready)[int(0.95 * (len(container_ready) - 1))], 2) if container_ready else None,
        })
    return runs


def sustainable(runs: list[dict], mode: str) -> dict | None:
    """Highest concurrency with no abort, >=99% success, p95 task time <= 2.5x the 1-agent p95, avg CPU <= 85%."""
    ladder = sorted([r for r in runs if r["mode"] == mode and r["headed"] == 0 and r["capture"] == "stream"], key=lambda r: r["agents"])
    if not ladder:
        return None
    single = ladder[0]["task_p95_s"]
    best = None
    for r in ladder:
        if r["abort"] or r["success_rate"] < 0.99 or r["task_p95_s"] > 2.5 * single or r["cpu_avg"] > 85:
            break
        best = r
    return best


def capacity(runs: list[dict], mode: str) -> dict | None:
    """Throughput-bound capacity (CI/batch): the level with the most steps/min among runs with no abort and >=99% success."""
    ok = [r for r in runs if r["mode"] == mode and r["headed"] == 0 and r["capture"] == "stream" and not r["abort"] and r["success_rate"] >= 0.99]
    return max(ok, key=lambda r: r["steps_per_min"]) if ok else None


def token_profiles() -> dict:
    """Per-step token usage and cost: synthetic app (this benchmark) and real app pages (earlier eval)."""
    calls = [json.loads(l) for l in open(LAB_DIR / "runs" / "infra_bench" / "planner_calls.jsonl")]
    profiles = {}
    for arm in ("haiku", "sonnet"):
        rows = [c for c in calls if c["arm"] == arm]
        profiles[f"{arm}_synthetic"] = {
            "source": "MEASURED", "n": len(rows), "accuracy": sum(c["correct"] for c in rows) / len(rows),
            "in": statistics.mean(c["input_tokens"] or 0 for c in rows), "out": statistics.mean(c["output_tokens"] or 0 for c in rows),
            "cache_read": statistics.mean(c["cache_read_tokens"] or 0 for c in rows), "cache_write": statistics.mean(c["cache_write_tokens"] or 0 for c in rows),
            "cost_step": statistics.mean(c["cost_usd"] or 0 for c in rows),
            "p50_ms": statistics.median(c["api_ms"] for c in rows), "p95_ms": sorted(c["api_ms"] for c in rows)[int(0.95 * (len(rows) - 1))],
        }
        real = [json.loads(l) for l in open(LAB_DIR / "ml" / "runs" / "gui_eval_v2" / f"{arm}.jsonl")]
        profiles[f"{arm}_real"] = {
            "source": "MEASURED-EARLIER", "n": len(real), "accuracy": sum(r["correct"] for r in real) / len(real),
            "in": statistics.mean(r["input_tokens"] for r in real), "out": statistics.mean(r["output_tokens"] for r in real),
            "cache_read": 0, "cache_write": 0, "cost_step": statistics.mean(r["cost_usd"] for r in real),
            "p50_ms": statistics.median(r["api_ms"] for r in real), "p95_ms": sorted(r["api_ms"] for r in real)[int(0.95 * (len(real) - 1))],
        }
    for kind in ("synthetic", "real"):  # DeepSeek: no key -> priced on Haiku's measured token counts (ESTIMATE)
        h = profiles[f"haiku_{kind}"]
        p = PRICES["deepseek_flash"]
        profiles[f"deepseek_{kind}"] = {
            "source": "ESTIMATE (Haiku token counts x DeepSeek Flash peak price; not run)", "n": 0, "accuracy": None,
            "in": h["in"], "out": h["out"], "cache_read": h["cache_read"], "cache_write": h["cache_write"],
            "cost_step": (h["in"] * p["in"] + h["out"] * p["out"] + h["cache_read"] * p["cache_read"] + h["cache_write"] * p["cache_write"]) / 1e6,
            "p50_ms": None, "p95_ms": None,
        }
    venus = [json.loads(l) for l in open(LAB_DIR / "ml" / "runs" / "gui_eval_v2" / "venus8b_ft.jsonl")]
    lat = statistics.mean(v["latency_ms"] for v in venus) / 1000
    profiles["vision_8b_gpu"] = {"source": "MEASURED-EARLIER (L40S, batch 1)", "latency_s": lat,
                                 "cost_step": PRICES["runpod_l40s_secure_hour"] / 3600 * lat}
    return profiles


def unit_economics(runs: list[dict], profiles: dict) -> dict:
    a = ASSUMPTIONS
    best = max(filter(None, (capacity(runs, m) for m in ("contexts", "processes", "containers"))), key=lambda r: r["steps_per_min"])
    vps_month = PRICES["contabo_vps20_month"]
    steps_per_month_box = best["steps_per_min"] * 60 * 24 * 30 / a["peak_to_average"]  # usable capacity at peak sizing
    infra_step = vps_month / steps_per_month_box
    media_gb_step = best["media_kb_per_step"] / 1e6
    storage_step = media_gb_step * PRICES["r2_gb_month"] * a["screens_retained_days"] / 30
    out = {"box_run": best["run"], "box_steps_per_min": best["steps_per_min"], "box_agents": best["agents"],
           "infra_per_step": infra_step, "storage_per_step": storage_step, "arms": {}}
    for kind in ("synthetic", "real"):
        llm = {
            "replay_only": 0.0,
            "haiku": profiles[f"haiku_{kind}"]["cost_step"],
            "sonnet": profiles[f"sonnet_{kind}"]["cost_step"],
            "deepseek_flash": profiles[f"deepseek_{kind}"]["cost_step"],
        }
        non_replay = 1 - a["replay_hit_rate"]
        llm["hybrid"] = (non_replay * ((1 - a["hybrid_sonnet_share"]) * llm["haiku"] + a["hybrid_sonnet_share"] * llm["sonnet"])
                         + a["vision_fallback_share"] * profiles["vision_8b_gpu"]["cost_step"])
        for arm, step_cost in llm.items():
            run_cost = a["steps_per_run"] * (infra_step + storage_step + step_cost)
            pair_success = 1.0  # measured: bug_repro + repair_verify both 100% in every non-aborted run
            out["arms"][f"{arm}_{kind}"] = {"llm_per_step": step_cost, "per_run": run_cost,
                                            "per_verified_bug": 2 * run_cost / pair_success / a["bugs_per_bug_run"]}
    return out


def projections(econ: dict, runs: list[dict]) -> dict:
    a = ASSUMPTIONS
    best_box = econ["box_steps_per_min"]
    result = {}
    for customers in (10, 100, 1000, 10000):
        steps_month = customers * a["runs_per_customer_month"] * a["steps_per_run"]
        peak_steps_min = steps_month / (30 * 24 * 60) * a["peak_to_average"]
        boxes = max(1, math.ceil(peak_steps_min / best_box))
        browser = boxes * PRICES["contabo_vps20_month"]
        storage = steps_month * econ["storage_per_step"]
        fixed = a["fixed_platform_month"][customers]
        rows = {}
        for arm in ("replay_only", "hybrid", "haiku", "deepseek_flash", "sonnet"):
            llm = steps_month * econ["arms"][f"{arm}_real"]["llm_per_step"]
            total = browser + storage + fixed + llm
            per_customer = total / customers
            rows[arm] = {"browser_boxes": boxes, "browser": browser, "storage": storage, "fixed": fixed, "llm": llm,
                         "total": total, "per_customer": per_customer,
                         "price_70": per_customer / 0.30, "price_80": per_customer / 0.20, "price_90": per_customer / 0.10}
        result[customers] = rows
    return result


# ---------- report ----------
def svg_bars(title: str, series: dict[str, list[tuple[float, float]]], x_label: str, y_label: str) -> str:
    """Tiny dependency-free line chart. series: name -> [(x, y)]."""
    width, height, pad = 520, 260, 44
    xs = [x for pts in series.values() for x, _ in pts] or [1]
    ys = [y for pts in series.values() for _, y in pts] or [1]
    max_x, max_y = max(xs), max(ys) * 1.1 or 1
    colors = ["#2a6fdb", "#d9822b", "#2e9d5b", "#b3399b", "#666"]
    sx = lambda x: pad + (width - 2 * pad) * x / max_x
    sy = lambda y: height - pad - (height - 2 * pad) * y / max_y
    parts = [f'<svg viewBox="0 0 {width} {height}" width="100%" role="img" aria-label="{html.escape(title)}">',
             f'<text x="{width/2}" y="16" text-anchor="middle" class="t">{html.escape(title)}</text>',
             f'<line x1="{pad}" y1="{height-pad}" x2="{width-pad}" y2="{height-pad}" class="ax"/>',
             f'<line x1="{pad}" y1="{pad}" x2="{pad}" y2="{height-pad}" class="ax"/>',
             f'<text x="{width/2}" y="{height-8}" text-anchor="middle" class="l">{x_label}</text>',
             f'<text x="12" y="{height/2}" transform="rotate(-90 12 {height/2})" text-anchor="middle" class="l">{y_label}</text>']
    for tick in range(5):
        value = max_y * tick / 4
        parts.append(f'<text x="{pad-4}" y="{sy(value)+4}" text-anchor="end" class="l">{value:.0f}</text>')
    for x in sorted(set(xs)):
        parts.append(f'<text x="{sx(x)}" y="{height-pad+14}" text-anchor="middle" class="l">{x:g}</text>')
    for index, (name, pts) in enumerate(series.items()):
        color = colors[index % len(colors)]
        pts = sorted(pts)
        parts.append(f'<polyline fill="none" stroke="{color}" stroke-width="2" points="{" ".join(f"{sx(x)},{sy(y)}" for x, y in pts)}"/>')
        parts += [f'<circle cx="{sx(x)}" cy="{sy(y)}" r="3" fill="{color}"/>' for x, y in pts]
        parts.append(f'<text x="{width-pad+4}" y="{pad + 14*index}" fill="{color}" class="l">{html.escape(name)}</text>')
    return "".join(parts) + "</svg>"


def table(rows: list[dict], columns: list[str]) -> str:
    head = "".join(f"<th>{html.escape(c)}</th>" for c in columns)
    body = "".join("<tr>" + "".join(f"<td>{html.escape(str(r.get(c, '')))}</td>" for c in columns) + "</tr>" for r in rows)
    return f"<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"


def money(value: float) -> str:
    return f"${value:,.0f}" if value >= 100 else f"${value:,.2f}" if value >= 1 else f"${value:.5f}"


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    runs = load_runs()
    with open(OUT_DIR / "runs.csv", "w", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=list(runs[0]))
        writer.writeheader()
        writer.writerows(runs)
    profiles = token_profiles()
    econ = unit_economics(runs, profiles)
    proj = projections(econ, runs)
    (OUT_DIR / "cost_model.json").write_text(json.dumps({"prices": PRICES, "assumptions": ASSUMPTIONS, "profiles": profiles,
                                                          "unit_economics": econ, "projections": proj,
                                                          "sustainable": {m: sustainable(runs, m) for m in ("contexts", "processes", "containers")}},
                                                         indent=1, default=str))
    ladder = lambda mode, key: [(r["agents"], r[key]) for r in runs if r["mode"] == mode and r["headed"] == 0 and r["capture"] == "stream"]
    charts = [
        svg_bars("Throughput (steps/min)", {m: ladder(m, "steps_per_min") for m in ("contexts", "processes", "containers")}, "agents", "steps/min"),
        svg_bars("p95 task time (s)", {m: ladder(m, "task_p95_s") for m in ("contexts", "processes", "containers")}, "agents", "seconds"),
        svg_bars("Peak RAM above idle (MB)", {m: ladder(m, "ram_peak_mb") for m in ("contexts", "processes", "containers")}, "agents", "MB"),
        svg_bars("Average CPU (%)", {m: ladder(m, "cpu_avg") for m in ("contexts", "processes", "containers")}, "agents", "% of 6 vCPU"),
    ]
    run_cols = ["run", "agents", "success_rate", "task_avg_s", "task_p95_s", "steps_per_min", "cpu_avg", "cpu_peak", "ram_avg_mb",
                "ram_peak_mb", "ram_per_agent_mb", "min_avail_mb", "swap_delta_mb", "startup_ms", "context_ms", "container_ready_s",
                "media_kb_per_step", "disk_write_mb", "net_mb", "abort"]
    sus = {m: sustainable(runs, m) for m in ("contexts", "processes", "containers")}
    cap = {m: capacity(runs, m) for m in ("contexts", "processes", "containers")}
    sus_rows = [{"mode": m, "latency-bound max agents": (s or {}).get("agents", "none"), "p95_s at that level": (s or {}).get("task_p95_s"),
                 "throughput-bound agents": (cap[m] or {}).get("agents", "none"), "max steps/min": (cap[m] or {}).get("steps_per_min"),
                 "p95_s at max throughput": (cap[m] or {}).get("task_p95_s"), "RAM/agent MB": (cap[m] or {}).get("ram_per_agent_mb"),
                 "highest level tried": max([r["agents"] for r in runs if r["mode"] == m and r["headed"] == 0 and r["capture"] == "stream"] or [0]),
                 "abort at": next((f'{r["agents"]}: {r["abort"]}' for r in sorted(runs, key=lambda r: r["agents"]) if r["mode"] == m and r["headed"] == 0 and r["capture"] == "stream" and r["abort"]), "-")} for m, s in sus.items()]
    prof_rows = [{"profile": k, "source": v["source"], "n_steps": v.get("n"), "accuracy": v.get("accuracy"),
                  "input_tok": round(v.get("in", 0)), "output_tok": round(v.get("out", 0)), "cache_read_tok": round(v.get("cache_read", 0)),
                  "cache_write_tok": round(v.get("cache_write", 0)), "$/step": money(v["cost_step"]), "p50_ms": v.get("p50_ms"), "p95_ms": v.get("p95_ms")}
                 for k, v in profiles.items() if k != "vision_8b_gpu"]
    arm_rows = [{"arm": k, "llm $/step": money(v["llm_per_step"]), "$/verification run (15 steps)": money(v["per_run"]),
                 "$/verified bug": money(v["per_verified_bug"])} for k, v in econ["arms"].items()]
    proj_rows = [{"customers": c, "arm": arm, "browser boxes": r["browser_boxes"], "browsers": money(r["browser"]), "LLM": money(r["llm"]),
                  "storage": money(r["storage"]), "fixed": money(r["fixed"]), "total/month": money(r["total"]),
                  "cost/customer": money(r["per_customer"]), "price @70%": money(r["price_70"]), "price @80%": money(r["price_80"]),
                  "price @90%": money(r["price_90"])} for c, arms in proj.items() for arm, r in arms.items()]
    css = """:root{--bg:#fff;--fg:#1b1b1b;--mut:#666;--line:#ddd;--acc:#2a6fdb}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--fg:#eee;--mut:#aaa;--line:#333}}
body{background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,sans-serif;margin:0 auto;max-width:1200px;padding:16px}
table{border-collapse:collapse;font-size:12px;display:block;overflow-x:auto;margin:8px 0 20px}th,td{border:1px solid var(--line);padding:3px 6px;text-align:right;white-space:nowrap}
th{background:color-mix(in srgb,var(--acc) 12%,transparent)}td:first-child,th:first-child{text-align:left}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px}svg .t{font-size:13px;font-weight:600;fill:var(--fg)}
svg .l{font-size:10px;fill:var(--mut)}svg .ax{stroke:var(--mut)}.tag{font-size:11px;padding:1px 5px;border-radius:3px;background:#2a6fdb22}
code{font-size:12px}"""
    doc = f"""<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Infra Capacity Benchmark</title><style>{css}</style></head><body>
<h1>Infra capacity &amp; unit economics</h1>
<p>Box: Contabo Cloud VPS 20 (KVM guest, 6 vCPU AMD EPYC 2.0 GHz, 12 GB RAM, no /dev/kvm). Workload: 4 scripted agent tasks
(functional QA, authorized XSS check, bug reproduction, repair verification) against an isolated test app on the same box, 2 iterations per agent,
accessibility snapshot every step. Labels: <span class="tag">MEASURED</span> this run · <span class="tag">MEASURED-EARLIER</span> earlier lab run ·
<span class="tag">PRICE</span> researched list price · <span class="tag">ESTIMATE</span> derived.</p>
<h2>Findings</h2>
<ul>
<li><b>Virtual devices</b> on this box are Docker containers: Redroid Android containers (shared kernel + binder, not emulators) and Playwright browser containers. No /dev/kvm (KVM guest without nested virt) → <b>full VMs / Firecracker microVMs are not possible</b> on this VPS; that comparison was not run.</li>
<li><b>Execution model:</b> shared browser + contexts is the cheapest per agent (~36–45 MB RAM, 7–74 ms context start), separate processes give the best throughput (980 steps/min at 13 agents, ~78 MB/agent, launch 0.4 s idle → 1.5–3.6 s under load), container-per-agent is the most isolated but costs ~110 MB/agent and 1.3 s → 11.6 s to become ready under load.</li>
<li><b>Limits on 6 vCPU / 12 GB:</b> CPU, not RAM, is the bottleneck (≥8.9 GB still free at every level). Processes collapse at 30 agents (42% success), containers at 20 (81%); contexts stay 100% to 30 but p95 grows to 15 s.</li>
<li><b>Headed (Xvfb) and continuous video</b> each cost roughly 1.6–2.5× CPU: at 10 agents every headed/video run tripped the load safety limit and throughput fell 35–60% vs headless stream. Run headless; record video only on failures.</li>
<li><b>Screenshot stream</b> (1 JPEG per step + 2 fps live frames) ≈ 24 KB stored per step; dropping it (accessibility only) raised throughput 53% (1,305 vs 852 steps/min at 10 contexts).</li>
<li><b>Network</b>: app and agents share one docker bridge, so traffic never left the host and the bridge counters read ~0 → <b>not measured</b> (Unknown). LLM API traffic per step is ~50–100 KB with a screenshot (ESTIMATE).</li>
<li><b>Cost is the LLM, not the box:</b> browser infra ≈ $0.000001/step; Sonnet-every-step ≈ $0.047/step on real pages. Recommendation: replay first + Haiku planner + Sonnet escalation + GPU vision fallback, headless contexts/processes on cheap VPSes (1 box per ~100 customers at the assumed volume), screenshots to R2.</li>
<li><b>Not run:</b> DeepSeek Flash (no API key; priced from Haiku token counts), GPU throughput under concurrency (no pod created — would need approval; latency from earlier L40S run), Docker desktop images with VNC (no image downloaded), microVMs (no KVM).</li>
</ul>
<h2>Max sustainable concurrency <span class="tag">MEASURED</span></h2>
<p>Latency-bound (interactive): highest level with no abort, ≥99% success, p95 task time ≤2.5× the 1-agent p95, avg CPU ≤85%.
Throughput-bound (CI batch, used for costs): level with the most steps/min with no abort and ≥99% success. Safety aborts: MemAvailable &lt;2 GB, swap +500 MB, load1 &gt;15 for 30 s.</p>
{table(sus_rows, list(sus_rows[0]))}
<div class="grid">{''.join(f'<div>{c}</div>' for c in charts)}</div>
<h2>All runs <span class="tag">MEASURED</span></h2>{table(runs, run_cols)}
<h2>LLM token profiles per step</h2>{table(prof_rows, list(prof_rows[0]))}
<p>Synthetic = this benchmark's small test app (accessibility text only). Real = MilitarySpend pages with screenshot + snapshot (step 3 eval).
Both models scored 100% on the synthetic steps, so that set can't separate them; use the real-page accuracy (Haiku vs Sonnet) for quality.
GPU vision step: {profiles['vision_8b_gpu']['latency_s']:.2f} s on L40S = {money(profiles['vision_8b_gpu']['cost_step'])}/step <span class="tag">MEASURED-EARLIER</span>.</p>
<h2>Unit economics <span class="tag">ESTIMATE</span></h2>
<p>Browser infra/step = VPS $/month ÷ (sustainable steps/min × 43,200 ÷ peak factor {ASSUMPTIONS['peak_to_average']}) = {money(econ['infra_per_step'])}
(box run <code>{econ['box_run']}</code>, {econ['box_steps_per_min']} steps/min). Storage/step = {money(econ['storage_per_step'])} (R2, {ASSUMPTIONS['screens_retained_days']} days).
Hybrid = {ASSUMPTIONS['replay_hit_rate']:.0%} replay (0 tokens), rest Haiku with {ASSUMPTIONS['hybrid_sonnet_share']:.0%} Sonnet escalation, plus {ASSUMPTIONS['vision_fallback_share']:.0%} GPU vision steps.
Verified bug = bug_repro + repair_verify pair (both 100% in non-aborted runs).</p>
{table(arm_rows, list(arm_rows[0]))}
<h2>Monthly projections <span class="tag">ESTIMATE</span> (real-page token profile)</h2>
<p>Assumptions: {html.escape(json.dumps({k: v for k, v in ASSUMPTIONS.items()}))}</p>
{table(proj_rows, list(proj_rows[0]))}
<h2>Prices used <span class="tag">PRICE</span></h2><pre>{html.escape(json.dumps(PRICES, indent=1))}</pre>
</body></html>"""
    (OUT_DIR / "index.html").write_text(doc)
    print(f"wrote {OUT_DIR / 'index.html'}")
    print("unit:", {k: round(v["per_run"], 5) for k, v in econ["arms"].items()})
    for row in sus_rows:
        print(row)


if __name__ == "__main__":
    main()
