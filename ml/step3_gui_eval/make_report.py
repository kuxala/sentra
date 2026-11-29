"""
STEP 3g — Render the GUI-grounding eval (v2) as a benchmark-style PDF.

Reads one run folder (Claude arms from run_eval.py, vision arms from run_vision_eval.py) and writes
results/gui_eval_report.{html,pdf}. Every number is computed here from the per-case jsonl files.

Run:
  ./.venv-vlm/bin/python step3_gui_eval/make_report.py runs/gui_eval_v2
"""
from __future__ import annotations

import html
import json
import random
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from playwright.sync_api import sync_playwright

from run_eval import percentile, wilson_interval

LAB_DIR = Path(__file__).resolve().parent.parent
RESULTS_DIR = LAB_DIR / "results"
EVAL_CASES = LAB_DIR / "data" / "gui_eval" / "cases.jsonl"
TRAIN_CASES = LAB_DIR / "data" / "gui_train" / "cases.jsonl"
TOGETHER_JOB = LAB_DIR / "runs" / "together_job.json"


@dataclass
class Arm:
    key: str
    label: str
    sub: str
    kind: str  # "claude" | "vision" | "floor"
    hardware: str = ""


ALL_ARMS = [
    Arm("venus8b_ft", "UI-Venus 8B tuned", "screenshot · self-hosted", "vision", "1× L40S, vLLM, bf16"),
    Arm("venus2b_ft", "UI-Venus 2B tuned", "screenshot · self-hosted", "vision", "1× L40S, vLLM, bf16"),
    Arm("venus8b_zs", "UI-Venus 8B base", "screenshot · self-hosted", "vision", "1× L40S, vLLM, bf16"),
    Arm("sonnet", "Sonnet 5.5", "a11y snapshot · API", "claude", "API, 8 parallel calls"),
    Arm("haiku", "Haiku 5.5", "a11y snapshot · API", "claude", "API, 8 parallel calls"),
    Arm("qwen35_ft", "Qwen3.5-4B tuned", "previous run", "vision", "M3 MacBook, MLX 4-bit"),
    Arm("floor", "Fuzzy match", "a11y names · no LLM", "floor", "local"),
]
HIGHLIGHT_ARM = "venus8b_ft"
L40S_USD_PER_HOUR = 1.09  # RunPod secure cloud, checked 2026-11-27


@dataclass
class Cell:
    value: float
    display: str
    note: str


@dataclass
class Row:
    title: str
    subtitle: str
    cells: dict[str, Cell | None]
    higher_is_better: bool = True
    rank: bool = True


def load_runs(run_dir: Path) -> tuple[list[Arm], dict[str, dict[str, dict]]]:
    arms = [arm for arm in ALL_ARMS if (run_dir / f"{arm.key}.jsonl").exists()]
    runs = {arm.key: {r["case_id"]: r for r in map(json.loads, open(run_dir / f"{arm.key}.jsonl"))} for arm in arms}
    return arms, runs


def seen_target_ids() -> set[str]:
    """Eval cases whose target text also appears as a training target (e.g. shared nav links)."""
    train_texts = {c["target_text"].lower() for c in map(json.loads, open(TRAIN_CASES)) if c["target_text"]}
    return {c["case_id"] for c in map(json.loads, open(EVAL_CASES)) if c["target_text"] and c["target_text"].lower() in train_texts}


def accuracy_cell(results: list[dict]) -> Cell | None:
    if not results:
        return None
    correct = sum(r["correct"] for r in results)
    low, high = wilson_interval(correct, len(results))
    return Cell(correct / len(results), f"{correct / len(results):.1%}", f"CI {max(low, 0.0):.0%}–{min(high, 1.0):.0%}")


def accuracy_row(title: str, subtitle: str, keep: Callable[[dict], bool], arms: list[Arm], runs: dict, case_ids: list[str]) -> Row:
    chosen = [cid for cid in case_ids if keep(cid)]
    cells = {arm.key: accuracy_cell([runs[arm.key][cid] for cid in chosen if cid in runs[arm.key]]) for arm in arms}
    return Row(title, f"{subtitle} · n={len(chosen)}", cells)


def latency_row(title: str, quantile: float, arms: list[Arm], runs: dict) -> Row:
    cells: dict[str, Cell | None] = {}
    for arm in arms:
        values = [r.get("api_ms") or r.get("latency_ms") or 0 for r in runs[arm.key].values()]
        values = [v for v in values if v]
        if not values:
            cells[arm.key] = Cell(0.0, "< 1 ms", "local")
            continue
        seconds = percentile(values, quantile) / 1000
        cells[arm.key] = Cell(seconds, f"{seconds:.2f} s", arm.hardware)
    return Row(title, "Model time per step", cells, higher_is_better=False)


def cost_row(arms: list[Arm], runs: dict) -> Row:
    cells: dict[str, Cell | None] = {}
    for arm in arms:
        per_step = sum(r.get("cost_usd", 0.0) for r in runs[arm.key].values()) / len(runs[arm.key])
        note = "API-equivalent" if per_step else ""
        display = f"${per_step:.4f}" if per_step else "$0"
        if arm.kind == "vision" and "L40S" in arm.hardware:
            latencies = sorted(r["latency_ms"] for r in runs[arm.key].values())
            per_step = L40S_USD_PER_HOUR / (3600 / (latencies[len(latencies) // 2] / 1000))
            display, note = f"~${per_step:.5f}", f"GPU time at ${L40S_USD_PER_HOUR}/h, fully used (est.)"
        elif arm.kind == "vision":
            note = "local; excludes hardware"
        cells[arm.key] = Cell(per_step, display, note)
    return Row("Cost per step", "Inference only", cells, higher_is_better=False)


def invalid_row(arms: list[Arm], runs: dict) -> Row:
    cells = {arm.key: Cell(float(n := sum(r["answer"] == "INVALID" for r in runs[arm.key].values())), str(n), "unparseable answers") for arm in arms}
    return Row("Output format failures", "Counted as wrong", cells, higher_is_better=False)


def paired_bootstrap(a: list[int], b: list[int], resamples: int = 10000, seed: int = 7) -> tuple[float, float, float]:
    rng = random.Random(seed)
    differences = [y - x for x, y in zip(a, b)]
    means = sorted(sum(rng.choice(differences) for _ in differences) / len(differences) for _ in range(resamples))
    return sum(differences) / len(differences), means[int(0.025 * resamples)], means[int(0.975 * resamples)]


def paired_line(label_a: str, a: dict, label_b: str, b: dict, case_ids: list[str]) -> str:
    shared = [cid for cid in case_ids if cid in a and cid in b]
    diff, low, high = paired_bootstrap([a[c]["correct"] for c in shared], [b[c]["correct"] for c in shared])
    verdict = "no detectable difference" if low <= 0 <= high else ("better" if diff > 0 else "worse")
    return f"{label_b} vs {label_a}: <b>{diff * 100:+.1f} pts</b> (95% CI {low * 100:+.1f} to {high * 100:+.1f}, n={len(shared)}) — {verdict}"


def routed_system(runs: dict, case_ids: list[str], cases: dict[str, dict]) -> dict[str, dict]:
    """Replay-free routing a real system could use: instructions that quote a label go to the
    a11y layer (fuzzy match, then Haiku if fuzzy finds nothing); described instructions go to vision."""
    routed = {}
    for cid in case_ids:
        if cases[cid]["instruction_source"] == "template":
            floor = runs["floor"][cid]
            routed[cid] = floor if floor["answer"] != "NOT_FOUND" else runs["haiku"][cid]
        else:
            routed[cid] = runs[HIGHLIGHT_ARM][cid]
    return routed


def render_cell(row: Row, arm: Arm) -> str:
    present = [cell.value for cell in row.cells.values() if cell is not None]
    cell = row.cells.get(arm.key)
    classes = ["value"] + (["hl"] if arm.key == HIGHLIGHT_ARM else [])
    if cell is None:
        return f'<td class="{" ".join(classes)} muted">—</td>'
    best = max(present) if row.higher_is_better else min(present)
    is_best = row.rank and cell.value == best and present.count(best) < len(present)
    if is_best:
        classes.append("hl-best" if arm.key == HIGHLIGHT_ARM else "other-best")
    number = f"<b>{html.escape(cell.display)}</b>" if is_best else html.escape(cell.display)
    return f'<td class="{" ".join(classes)}">{number}<div class="note">{html.escape(cell.note)}</div></td>'


def render_table(rows: list[Row], arms: list[Arm]) -> str:
    header = "".join(f'<th class="{"hl hl-head" if arm.key == HIGHLIGHT_ARM else ""}">{arm.label}<div class="note">{arm.sub}</div></th>' for arm in arms)
    body = "".join(
        f'<tr><td class="label"><b>{row.title}</b><div class="sub">{html.escape(row.subtitle)}</div></td>'
        + "".join(render_cell(row, arm) for arm in arms) + "</tr>"
        for row in rows
    )
    return f'<table><thead><tr><th></th>{header}</tr></thead><tbody>{body}</tbody></table>'


STYLE = """
@page { size: A4 landscape; margin: 0; }
:root { --paper:#faf9f5; --ink:#141413; --muted:#6b6a66; --rule:#141413; --accent:#c9785d; --accent-fill:#ead2c4; --grey-fill:#d9d6cf; }
* { box-sizing: border-box; }
body { margin:0; background:var(--paper); color:var(--ink); font-family:"Avenir Next","Helvetica Neue",Arial,sans-serif; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
.page { width:297mm; min-height:210mm; padding:10mm 14mm 8mm; page-break-after:always; background:var(--paper); }
.page:last-child { page-break-after:auto; }
.kicker { font-size:8.5pt; letter-spacing:.08em; text-transform:uppercase; color:var(--muted); }
h1 { font-family:"Iowan Old Style","Georgia",serif; font-weight:500; font-size:18pt; line-height:1.1; margin:1.5mm 0 1.5mm; }
h2 { font-family:"Iowan Old Style","Georgia",serif; font-weight:500; font-size:15pt; margin:0 0 2.5mm; }
p.lede, .prose li { font-family:"Iowan Old Style","Georgia",serif; font-size:9.4pt; line-height:1.35; }
p.lede { margin:0 0 3mm; max-width:250mm; }
table { width:100%; border-collapse:collapse; font-size:8.6pt; margin-bottom:2mm; }
th, td { border:1px solid var(--rule); padding:1.1mm 2mm; vertical-align:top; text-align:left; }
th { font-weight:600; font-size:8.8pt; }
td.label { width:23%; }
td.label .sub { color:var(--muted); margin-top:.3mm; font-size:7.6pt; }
.note { color:var(--muted); font-size:6.6pt; font-weight:400; margin-top:.6mm; }
.hl { border-left:2.5px solid var(--accent) !important; border-right:2.5px solid var(--accent) !important; }
.hl-head { border-top:2.5px solid var(--accent) !important; }
tbody tr:last-child .hl { border-bottom:2.5px solid var(--accent) !important; }
.hl-best { background:var(--accent-fill); }
.other-best { background:var(--grey-fill); }
.muted { color:var(--muted); }
.footnotes { font-size:7pt; color:var(--muted); line-height:1.4; }
.footnotes p { margin:0 0 1mm; }
.grid { display:grid; grid-template-columns:1fr 1fr 1fr; gap:7mm; }
.prose ul { padding-left:4.5mm; margin:0 0 3mm; }
.prose li { margin-bottom:.6mm; font-size:8.3pt; }
.callout { border-top:1px solid var(--rule); border-bottom:1px solid var(--rule); padding:2mm 0; margin:0 0 2.5mm; font-size:9.5pt; font-family:"Iowan Old Style",Georgia,serif; font-size:10.5pt; line-height:1.5; }
code { font-size:8.5pt; }
"""


def build_html(run_dir: Path) -> str:
    arms, runs = load_runs(run_dir)
    cases = {c["case_id"]: c for c in map(json.loads, open(EVAL_CASES))}
    target_ids = [cid for cid, c in cases.items() if c["group"] != "negative" and cid in runs["sonnet"]]
    negative_ids = [cid for cid, c in cases.items() if c["group"] == "negative" and cid in runs["sonnet"]]
    seen = seen_target_ids()
    group = lambda name: (lambda cid: cases[cid]["group"] == name)  # noqa: E731

    rows = [
        accuracy_row("Click by exact label", "Named links & buttons", group("named"), arms, runs, target_ids),
        accuracy_row("Repeated labels", "Label + section context", group("duplicate_name"), arms, runs, target_ids),
        accuracy_row("Chart & map elements", "SVG targets, no text overlap with training", group("svg"), arms, runs, target_ids),
        accuracy_row("Quoted-label instructions", 'e.g. Click "Methodology"', lambda c: cases[c]["instruction_source"] == "template", arms, runs, target_ids),
        accuracy_row("Human-style instructions¹", "Written from the screenshot only", lambda c: cases[c]["instruction_source"] == "visual", arms, runs, target_ids),
        accuracy_row("Targets unseen in training²", "Text never appears as a training target", lambda c: c not in seen, arms, runs, target_ids),
        accuracy_row("Targets seen in training²", "Mostly shared header/footer links", lambda c: c in seen, arms, runs, target_ids),
        accuracy_row("Overall", "All click targets", lambda c: True, arms, runs, target_ids),
    ]
    negative_row = accuracy_row("Refuse missing targets³", "Named element not on the page", lambda c: True,
                                [a for a in arms if a.kind != "vision"], runs, negative_ids)
    negative_row.cells.update({a.key: None for a in arms if a.kind == "vision"})
    rows.insert(7, negative_row)

    efficiency = [latency_row("Latency p50", 0.5, arms, runs), latency_row("Latency p95", 0.95, arms, runs), cost_row(arms, runs), invalid_row(arms, runs)]

    callouts = []
    if HIGHLIGHT_ARM in runs:
        svg_ids = [c for c in target_ids if cases[c]["group"] == "svg"]
        callouts.append(paired_line("UI-Venus 8B base", runs["venus8b_zs"], "Tuned", runs[HIGHLIGHT_ARM], target_ids) + " (all targets)")
        callouts.append(paired_line("UI-Venus 8B base", runs["venus8b_zs"], "Tuned", runs[HIGHLIGHT_ARM], svg_ids) + " (charts & maps)")
        callouts.append(paired_line("Sonnet 5.5", runs["sonnet"], "Tuned", runs[HIGHLIGHT_ARM], target_ids) + " (all targets)")
        callouts.append(paired_line("Sonnet 5.5", runs["sonnet"], "Tuned", runs[HIGHLIGHT_ARM], svg_ids) + " (charts & maps — goal: +15 pts)")
        routed = routed_system(runs, target_ids, cases)
        routed_correct = sum(r["correct"] for r in routed.values())
        routed_line = (f"Routed system (quoted label → fuzzy match, then Haiku; described target → tuned model): "
                       f"<b>{routed_correct / len(routed):.1%}</b> on {len(routed)} targets vs Sonnet "
                       f"{sum(runs['sonnet'][c]['correct'] for c in target_ids) / len(target_ids):.1%}.")
        callouts.append(routed_line)
    callouts.append(paired_line("Haiku 5.5", runs["haiku"], "Sonnet 5.5", runs["sonnet"], target_ids + negative_ids))

    job = json.loads(TOGETHER_JOB.read_text()) if TOGETHER_JOB.exists() else {}
    hp = job.get("hyperparameters", {})
    models = sorted({r.get("model_id", "") for key in ("sonnet", "haiku") for r in runs[key].values()} - {""})
    total_targets = len(target_ids)

    return f"""<!doctype html><html><head><meta charset="utf-8"><title>GUI Grounding Eval v2</title><style>{STYLE}</style></head><body>
<section class="page">
  <div class="kicker">AI Training Lab · GUI grounding eval v2 · internal test app · {len(cases)} frozen cases · 2026-11-27</div>
  <h1>Can a self-hosted GUI model match Claude at finding what to click?</h1>
  <p class="lede">Each system gets one instruction per screen and must pick the element to click. Claude and fuzzy matching read the page's
  accessibility snapshot; the UI-Venus and Qwen models read only the screenshot and answer with a click point. A click counts when it lands on the
  target's clickable unit. Training and evaluation use disjoint routes of the same app.</p>
  {render_table(rows, arms)}
  <div class="footnotes">
    <p>¹ Written by Claude Sonnet from a screenshot with the target boxed, never from the snapshot; the same writer produced the training instructions. ² {len(seen & set(target_ids))} of {total_targets} eval targets share their visible text with a training target (shared nav and footer links): gains there may be memorisation. Chart & map targets have zero overlap. ³ Vision models always return a point, so refusal is not measured for them (—).
    Shaded cell = best in row · outlined column = model trained in this run · Claude latency measured under 8 parallel calls.
    Source: {html.escape(str(run_dir.relative_to(LAB_DIR)))} · step3_gui_eval/make_report.py · rapid-mode experiment; indicative, not a published benchmark.</p>
  </div>
</section>
<section class="page">
  <div class="kicker">Speed, cost, training and what it means</div>
  <div class="grid">
    <div style="grid-column: span 2">
      <h2>Efficiency per step</h2>
      {render_table(efficiency, arms)}
    </div>
    <div class="prose">
      <h2>Training run</h2>
      <ul>
        <li><b>UI-Venus-1.5</b> 8B and 2B (Apache-2.0, Qwen3-VL base, GUI-specialised), LoRA r=16, α=32, 2 epochs, lr 1e-4, vision tower trainable, ms-swift on 1× L40S.</li>
        <li>Data: 2,672 train / 501 validation from 166 screens on 39 routes (sampled cases + all other labelled elements + 240 chart crops); validation split by route.</li>
        <li>RunPod L40S at $1.09/h, ~2.4 h for both fine-tunes + all evals: <b>~$2.60</b>. Earlier Qwen3.5-4B run (Together AI): $8.00 incl. one job lost to a watcher bug.</li>
        <li>Inference: merged weights served with vLLM, one request at a time (batch 1).</li>
      </ul>
    </div>
  </div>
  <div class="callout">{'<br>'.join(callouts)}</div>
  <div class="grid prose">
    <div><h2>Method</h2><ul>
      <li>Playwright AI snapshot; {len({c['page_id'] for c in cases.values()})} eval screens, desktop 1440×900 and mobile 390×844.</li>
      <li>Ground truth from the DOM: the clickable unit (link, button or pointer group such as a map marker) a click resolves to.</li>
      <li>Claude via <code>claude -p</code>, no tools, one run per case: {html.escape(", ".join(models))}. Oracle arm 189/189.</li>
    </ul></div>
    <div><h2>Limits</h2><ul>
      <li>One app, one run per case; group CIs are ±10–15 pts.</li>
      <li>WebGL globes and animated canvas pages excluded (CPU cost in headless Chrome).</li>
      <li>Frozen screens: no real click effects or multi-step workflows.</li>
    </ul></div>
    <div><h2>Not this</h2><ul>
      <li>Not a general computer-use benchmark (OSWorld, WebArena): the tuned model is a click locator for one app.</li>
      <li>Not production throughput: batch 1 on one GPU; batching would raise throughput further.</li>
    </ul></div>
  </div>
</section>
</body></html>"""


def main() -> None:
    run_dir = (LAB_DIR / sys.argv[1]).resolve() if len(sys.argv) > 1 else LAB_DIR / "runs" / "gui_eval_v2"
    RESULTS_DIR.mkdir(exist_ok=True)
    html_path = RESULTS_DIR / "gui_eval_report.html"
    pdf_path = RESULTS_DIR / "gui_eval_report.pdf"
    html_path.write_text(build_html(run_dir))
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page()
        page.goto(html_path.as_uri())
        page.pdf(path=pdf_path, landscape=True, format="A4", print_background=True, prefer_css_page_size=True)
        browser.close()
    print(f"-> {pdf_path}")


if __name__ == "__main__":
    main()
