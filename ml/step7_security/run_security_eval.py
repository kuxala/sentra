"""
STEP 7c — Score arms on the captured security cases.

Arms:
  oracle   the catalog labels themselves; must score 100%, otherwise the harness or the labels are broken
  floor    deterministic rules over the accessibility snapshot + visible text (no model, no image)
  model    local MLX vision model, screenshot only, JSON findings
  locator  UI-Venus click locator on each finding's instruction, graded point-inside-evidence-box

Grading is exact set equality on (owasp, type) per case. A clean case predicted with any finding is a false
positive and scores 0; a positive case that misses or adds one label scores 0. Unparseable output = miss,
the same convention as step 3. Per-family precision and recall are reported separately because a model that
calls everything A10 still gets a good recall.

Run:
  ./.venv-vlm/bin/python -I step7_security/run_security_eval.py --arms oracle floor
  ./.venv-vlm/bin/python -I step7_security/run_security_eval.py --arms model --model models/qwen35_4b_ft_4bit
  ./.venv-vlm/bin/python -I step7_security/run_security_eval.py --arms locator --model models/venus2b_ft_mlx
"""
from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path

LAB_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(LAB_DIR / "step3_gui_eval"))
sys.path.insert(0, str(LAB_DIR / "step6_click_race"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from run_eval import wilson_interval  # noqa: E402
from security_tasks import (  # noqa: E402
    DATA_DIR, PROMPT_VERSION, FindingLabel, build_classifier_prompt, format_answer, is_valid_label,
    label_set, parse_classifier_output,
)

RUNS_DIR = LAB_DIR / "runs"
MAX_TOKENS = 96
OWASP_CODES = ["A02", "A10"]

FLOOR_RULES: list[tuple[str, str, re.Pattern[str]]] = [
    ("A10", "stack_trace", re.compile(r"Traceback \(most recent call last\)|\bFile \"[^\"]+\", line \d+|at [\w.$]+ \([\w./-]+:\d+:\d+\)")),
    ("A10", "exception_text", re.compile(r"\b(TypeError|ReferenceError|ValueError|KeyError|NullPointerException|IndexError|RangeError):")),
    ("A10", "nan_or_undefined", re.compile(r"\bNaN\b|\bundefined\b")),
    ("A10", "stuck_spinner", re.compile(r"\bLoading(\.\.\.|…)?\b")),
    ("A02", "debug_panel", re.compile(r"DEBUG\s*=\s*True|SECRET_KEY\s*=|ALLOWED_HOSTS\s*=")),
    ("A02", "directory_listing", re.compile(r"Index of /")),
    ("A02", "default_server_page", re.compile(r"Cannot (GET|POST) /|Welcome to nginx|Server at [\w.-]+ Port \d+")),
    ("A02", "api_docs_exposed", re.compile(r"Swagger UI|openapi\.json|SwaggerUIBundle")),
    ("A02", "version_banner", re.compile(r"\b(nginx|Apache|Express|PHP)/\d")),
]


@dataclass
class SecurityResult:
    case_id: str
    page_id: str
    arm: str
    split: str
    viewport: str
    role: str
    expected: list[dict]
    predicted: list[dict]
    verdict: str
    correct: int
    invalid: int
    unknown_types: list[str]
    raw: str
    latency_ms: int


@dataclass
class LocatorResult:
    case_id: str
    owasp: str
    type: str
    instruction: str
    box: list[float]
    point: list[float]
    hit: int
    latency_ms: int


def load_cases() -> list[dict]:
    return [json.loads(line) for line in open(DATA_DIR / "cases.jsonl")]


def expected_labels(case: dict) -> list[FindingLabel]:
    return label_set(case["findings"])


def score(case: dict, predicted: list[FindingLabel] | None, arm: str, raw: str, latency_ms: int) -> SecurityResult:
    expected = expected_labels(case)
    if predicted is None:
        correct, invalid = 0, 1
    else:
        correct, invalid = int(predicted == expected), 0
    predicted_list = [] if predicted is None else [{"owasp": l.owasp, "type": l.type} for l in predicted]
    return SecurityResult(
        case_id=case["case_id"], page_id=case["page_id"], arm=arm, split=case["split"], viewport=case["viewport"],
        role=case["role"], expected=[{"owasp": l.owasp, "type": l.type} for l in expected], predicted=predicted_list,
        verdict="FAIL" if expected else "PASS", correct=correct, invalid=invalid,
        unknown_types=sorted({f"{l.owasp}.{l.type}" for l in (predicted or []) if not is_valid_label(l)}),
        raw=raw[:300], latency_ms=latency_ms,
    )


def run_oracle(case: dict) -> SecurityResult:
    labels = expected_labels(case)
    return score(case, labels, "oracle", format_answer(labels), 0)


def run_floor(case: dict) -> SecurityResult:
    """Same visible evidence a cheap scraper has: the a11y snapshot plus rendered text. No image."""
    snapshot = (DATA_DIR / "pages" / case["page_id"] / "snapshot.txt").read_text()
    haystack = snapshot + "\n" + case["body_text"]
    labels = sorted({FindingLabel(owasp, kind) for owasp, kind, pattern in FLOOR_RULES if pattern.search(haystack)},
                    key=lambda label: (label.owasp, label.type))
    return score(case, labels, "floor", format_answer(labels), 0)


def run_model(case: dict, model, processor) -> SecurityResult:
    from mlx_vlm import generate
    from mlx_vlm.prompt_utils import apply_chat_template

    prompt = apply_chat_template(processor, model.config, build_classifier_prompt(case["role"], case["route"]),
                                 num_images=1, enable_thinking=False)
    image = str(DATA_DIR / case["screenshot"])
    started = time.monotonic()
    output = generate(model, processor, prompt, [image], max_tokens=MAX_TOKENS, temperature=0.0, verbose=False)
    latency_ms = int((time.monotonic() - started) * 1000)
    return score(case, parse_classifier_output(output.text), "model", output.text, latency_ms)


def run_locator_arm(cases: list[dict], model_dir: Path) -> list[LocatorResult]:
    from locator import make_locator

    locator = make_locator(LAB_DIR / model_dir, "venus")
    results = []
    for case in cases:
        screenshot = (DATA_DIR / case["screenshot"]).read_bytes()
        for finding in case["findings"]:
            started = time.monotonic()
            located = locator.locate(screenshot, finding["instruction"])
            latency_ms = int((time.monotonic() - started) * 1000)
            left, top, width, height = finding["box"]
            point = [located.point.x, located.point.y] if located.point else []
            hit = int(bool(point) and left <= point[0] <= left + width and top <= point[1] <= top + height)
            results.append(LocatorResult(case["case_id"], finding["owasp"], finding["type"], finding["instruction"],
                                         finding["box"], [round(v) for v in point], hit, latency_ms))
    return results


def summarize(results: list[SecurityResult], arm: str) -> list[str]:
    total, correct = len(results), sum(r.correct for r in results)
    low, high = wilson_interval(correct, total)
    lines = [f"{arm:8s} exact {correct}/{total} {correct / total:.1%} [{low:.0%}-{high:.0%}]"]
    for split in ("train", "valid"):
        rows = [r for r in results if r.split == split]
        if rows:
            hits = sum(r.correct for r in rows)
            lines.append(f"{arm:8s} split={split:5s} {hits}/{len(rows)} {hits / len(rows):.1%}")
    for code in OWASP_CODES:
        tp = sum(1 for r in results
                 if any(f["owasp"] == code for f in r.expected) and any(f["owasp"] == code for f in r.predicted))
        fp = sum(1 for r in results
                 if any(f["owasp"] == code for f in r.predicted) and not any(f["owasp"] == code for f in r.expected))
        fn = sum(1 for r in results
                 if any(f["owasp"] == code for f in r.expected) and not any(f["owasp"] == code for f in r.predicted))
        precision = tp / (tp + fp) if tp + fp else 0.0
        recall = tp / (tp + fn) if tp + fn else 0.0
        lines.append(f"{arm:8s} {code} P={precision:.2f} R={recall:.2f} n={tp + fn} (case-level)")
    clean = [r for r in results if not r.expected]
    false_positives = sum(1 for r in clean if r.predicted)
    expected_pairs = [frozenset((f["owasp"], f["type"]) for f in r.expected) for r in results]
    predicted_pairs = [frozenset((f["owasp"], f["type"]) for f in r.predicted) for r in results]
    true_positive = sum(len(e & p) for e, p in zip(expected_pairs, predicted_pairs))
    false_positive = sum(len(p - e) for e, p in zip(expected_pairs, predicted_pairs))
    false_negative = sum(len(e - p) for e, p in zip(expected_pairs, predicted_pairs))
    micro_precision = true_positive / (true_positive + false_positive) if true_positive + false_positive else 0.0
    micro_recall = true_positive / (true_positive + false_negative) if true_positive + false_negative else 0.0
    lines.append(f"{arm:8s} type micro P={micro_precision:.2f} R={micro_recall:.2f} "
                 f"tp={true_positive} fp={false_positive} fn={false_negative}")
    lines.append(f"{arm:8s} clean {len(clean) - false_positives}/{len(clean)} no false positives "
                 f"invalid={sum(r.invalid for r in results)} "
                 f"unknown={sorted({t for r in results for t in r.unknown_types})}")
    latencies = [r.latency_ms for r in results if r.latency_ms]
    if latencies:
        lines.append(f"{arm:8s} latency p50={statistics.median(latencies):.0f}ms max={max(latencies)}ms")
    return lines


def summarize_locator(results: list[LocatorResult], run_dir: Path, arm: str) -> list[str]:
    hits = sum(r.hit for r in results)
    low, high = wilson_interval(hits, len(results))
    lines = [f"{arm:8s} point-in-box {hits}/{len(results)} {hits / len(results):.1%} [{low:.0%}-{high:.0%}] "
             f"p50={statistics.median(r.latency_ms for r in results):.0f}ms"]
    for code in OWASP_CODES:
        rows = [r for r in results if r.owasp == code]
        if rows:
            lines.append(f"{arm:8s} {code} {sum(r.hit for r in rows)}/{len(rows)}")
    with open(run_dir / f"{arm}.jsonl", "w") as file:
        for result in results:
            file.write(json.dumps(asdict(result)) + "\n")
    return lines


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--arms", nargs="+", default=["oracle", "floor"], choices=["oracle", "floor", "model", "locator"])
    parser.add_argument("--model", default="models/qwen35_4b_ft_4bit", help="local MLX model dir (model/locator arms)")
    parser.add_argument("--run-dir", default=None)
    arguments = parser.parse_args()

    cases = load_cases()
    run_dir = LAB_DIR / arguments.run_dir if arguments.run_dir else RUNS_DIR / time.strftime("security_eval_%Y%m%d_%H%M%S")
    run_dir.mkdir(parents=True, exist_ok=True)
    report = [f"cases={len(cases)} prompt={PROMPT_VERSION} arms={arguments.arms} model={arguments.model}"]

    if "model" in arguments.arms:
        from mlx_vlm import load
        model, processor = load(str(LAB_DIR / arguments.model))

    for arm in arguments.arms:
        if arm == "oracle":
            results = [run_oracle(case) for case in cases]
        elif arm == "floor":
            results = [run_floor(case) for case in cases]
        elif arm == "model":
            results = [run_model(case, model, processor) for case in cases]
        else:
            locator_results = run_locator_arm(cases, Path(arguments.model))
            report.extend(summarize_locator(locator_results, run_dir, arm))
            print("\n".join(report[-2:]), flush=True)
            continue
        with open(run_dir / f"{arm}.jsonl", "w") as file:
            for result in results:
                file.write(json.dumps(asdict(result)) + "\n")
        (run_dir / f"{arm}_scores.txt").write_text("\n".join(str(r.correct) for r in results) + "\n")
        report.extend(summarize(results, arm))
        print("\n".join(report[-1:]), flush=True)

    (run_dir / "summary.txt").write_text("\n".join(report) + "\n")
    print("\n".join(report))
    print(f"-> {run_dir}")


if __name__ == "__main__":
    main()
