"""
STEP 3b — Score arms on the frozen GUI-grounding cases from collect_cases.py.

Arms:
  oracle   returns the first acceptable ref (or NOT_FOUND). Must score 100%, else the harness is broken.
  floor    no LLM: fuzzy-match the instruction text against accessible names (difflib, threshold fixed at 0.6).
  haiku    claude -p --model haiku, snapshot + instruction -> ref or NOT_FOUND
  sonnet   claude -p --model sonnet, same prompt

Grading is code only: correct when the answer is NOT_FOUND and the case expects NOT_FOUND,
or the answer is one of the refs that hit the target element. Unparseable output = wrong.

Run:
  ./.venv-vlm/bin/python -I step3_gui_eval/run_eval.py --arms oracle floor haiku sonnet
"""
from __future__ import annotations

import argparse
import difflib
import json
import math
import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from pathlib import Path

LAB_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = LAB_DIR / "data" / "gui_eval"
RUNS_DIR = LAB_DIR / "runs"
FLOOR_THRESHOLD = 0.6
ANSWER_PATTERN = re.compile(r"^\s*`?(NOT_FOUND|[a-z0-9]*e\d+)`?\s*$")
SNAPSHOT_LINE = re.compile(r'^\s*- \'?([\w-]+)(?: "((?:[^"\\]|\\.)*)")?[^\n]*?\[ref=([a-z0-9]+)\]')
INTERACTIVE_ROLES = {
    "link", "button", "tab", "menuitem", "checkbox", "radio", "combobox", "textbox",
    "searchbox", "switch", "option", "slider", "spinbutton",
}

SYSTEM_PROMPT = (
    "You control a web browser through an accessibility snapshot. Each element has a [ref=...] id. "
    "Given an instruction, reply with ONLY the ref of the element to click (for example: f12e34). "
    "If no element in the snapshot matches the instruction, reply with ONLY: NOT_FOUND"
)


@dataclass
class CaseResult:
    case_id: str
    arm: str
    group: str
    instruction_source: str
    viewport: str
    answer: str
    raw_output: str
    correct: int
    model_id: str
    api_ms: int
    wall_ms: int
    cost_usd: float
    input_tokens: int
    output_tokens: int
    error: str


def target_is_svg(case: dict) -> bool:
    targets = json.loads((DATA_DIR / "pages" / case["page_id"] / "targets.json").read_text())
    return any(t["in_svg"] for t in targets if t["box"] == case["target_box"])


def load_cases() -> list[dict]:
    """Drops not_in_tree cases on HTML elements: on heavy map pages ref tagging timed out,
    so real links were mislabelled as unreachable (verified: they have refs in the snapshot)."""
    cases = [json.loads(line) for line in open(DATA_DIR / "cases.jsonl")]
    kept = [c for c in cases if c["group"] != "not_in_tree" or target_is_svg(c)]
    print(f"excluded {len(cases) - len(kept)} mislabelled not_in_tree cases (non-svg targets)")
    return kept


def read_snapshot(page_id: str) -> str:
    return (DATA_DIR / "pages" / page_id / "snapshot.txt").read_text()


def grade(case: dict, answer: str) -> int:
    if case["expected"] == "NOT_FOUND":
        return int(answer == "NOT_FOUND")
    return int(answer in case["acceptable_refs"])


def empty_result(case: dict, arm: str, answer: str) -> CaseResult:
    return CaseResult(case["case_id"], arm, case["group"], case["instruction_source"], case["viewport"],
                      answer, answer, grade(case, answer), "", 0, 0, 0.0, 0, 0, "")


def run_oracle(case: dict) -> CaseResult:
    answer = case["acceptable_refs"][0] if case["expected"] == "REF" else "NOT_FOUND"
    return empty_result(case, "oracle", answer)


def run_floor(case: dict) -> CaseResult:
    wanted = re.sub(r'^click\s+(the\s+)?', "", case["instruction"].lower()).split(" in the ")[0].strip(' ".')
    best_ref, best_score = "NOT_FOUND", 0.0
    for line in read_snapshot(case["page_id"]).splitlines():
        match = SNAPSHOT_LINE.match(line)
        if not match or match.group(1) not in INTERACTIVE_ROLES or not match.group(2):
            continue
        score = difflib.SequenceMatcher(None, wanted, match.group(2).lower()).ratio()
        if score > best_score:
            best_ref, best_score = match.group(3), score
    answer = best_ref if best_score >= FLOOR_THRESHOLD else "NOT_FOUND"
    return empty_result(case, "floor", answer)


def run_claude(case: dict, model: str) -> CaseResult:
    prompt = f"Accessibility snapshot:\n```\n{read_snapshot(case['page_id'])}\n```\n\nInstruction: {case['instruction']}"
    started = time.monotonic()
    error, raw, answer = "", "", "INVALID"
    usage: dict = {}
    model_id, api_ms, cost = "", 0, 0.0
    try:
        completed = subprocess.run(
            ["claude", "-p", "--model", model, "--tools", "", "--strict-mcp-config", "--setting-sources", "",
             "--no-session-persistence", "--system-prompt", SYSTEM_PROMPT, "--output-format", "json"],
            input=prompt, capture_output=True, text=True, timeout=300, cwd="/tmp",
        )
        payload = json.loads(completed.stdout)
        raw = str(payload.get("result", ""))
        usage = payload.get("usage", {})
        model_id = ",".join(payload.get("modelUsage", {}).keys())
        api_ms = int(payload.get("duration_api_ms", 0))
        cost = float(payload.get("total_cost_usd", 0.0))
        if payload.get("is_error"):
            error = raw[:200]
        match = ANSWER_PATTERN.match(raw)
        if match:
            answer = match.group(1)
    except (subprocess.TimeoutExpired, json.JSONDecodeError) as exception:
        error = type(exception).__name__
    wall_ms = int((time.monotonic() - started) * 1000)
    input_tokens = int(usage.get("input_tokens", 0)) + int(usage.get("cache_read_input_tokens", 0)) + int(usage.get("cache_creation_input_tokens", 0))
    return CaseResult(case["case_id"], model, case["group"], case["instruction_source"], case["viewport"],
                      answer, raw[:300], 0 if error else grade(case, answer), model_id, api_ms, wall_ms, cost,
                      input_tokens, int(usage.get("output_tokens", 0)), error)


def wilson_interval(successes: int, total: int) -> tuple[float, float]:
    if total == 0:
        return (0.0, 0.0)
    z = 1.96
    p = successes / total
    center = (p + z * z / (2 * total)) / (1 + z * z / total)
    half = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / (1 + z * z / total)
    return (center - half, center + half)


def percentile(values: list[int], q: float) -> int:
    if not values:
        return 0
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(q * len(ordered)))]


def summarize(results: list[CaseResult], arm: str) -> list[str]:
    lines = []
    buckets: dict[str, list[CaseResult]] = {"ALL": results}
    for result in results:
        buckets.setdefault(f"group={result.group}", []).append(result)
        buckets.setdefault(f"source={result.instruction_source}", []).append(result)
        buckets.setdefault(f"viewport={result.viewport}", []).append(result)
    for key, bucket in buckets.items():
        correct = sum(r.correct for r in bucket)
        low, high = wilson_interval(correct, len(bucket))
        lines.append(f"{arm:7s} {key:24s} {correct:3d}/{len(bucket):<3d} {correct / len(bucket):6.1%}  [{low:.0%}-{high:.0%}]")
    api_latencies = [r.api_ms for r in results if r.api_ms]
    if api_latencies:
        errors = sum(1 for r in results if r.error)
        invalid = sum(1 for r in results if r.answer == "INVALID")
        lines.append(f"{arm:7s} api_ms p50={percentile(api_latencies, 0.5)} p95={percentile(api_latencies, 0.95)}  "
                     f"cost=${sum(r.cost_usd for r in results):.3f}  avg_in_tokens={sum(r.input_tokens for r in results) // len(results)}  "
                     f"errors={errors} invalid={invalid}  models={sorted({r.model_id for r in results})}")
    return lines


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--arms", nargs="+", default=["oracle", "floor", "haiku", "sonnet"])
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--limit", type=int, default=0, help="only the first N cases (smoke test)")
    parser.add_argument("--run-dir", default=None, help="write into this run folder (lets arms run as parallel processes)")
    arguments = parser.parse_args()

    cases = load_cases()
    if arguments.limit:
        cases = cases[: arguments.limit]
    run_dir = LAB_DIR / arguments.run_dir if arguments.run_dir else RUNS_DIR / time.strftime("gui_eval_%Y%m%d_%H%M%S")
    run_dir.mkdir(parents=True, exist_ok=True)
    report: list[str] = [f"cases={len(cases)} arms={arguments.arms}"]

    for arm in arguments.arms:
        if arm == "oracle":
            results = [run_oracle(case) for case in cases]
        elif arm == "floor":
            results = [run_floor(case) for case in cases]
        else:
            with ThreadPoolExecutor(max_workers=arguments.workers) as pool:
                results = list(pool.map(lambda case: run_claude(case, arm), cases))
        with open(run_dir / f"{arm}.jsonl", "w") as file:
            for result in results:
                file.write(json.dumps(asdict(result)) + "\n")
        # one 0/1 per line, same case order in every arm -> paired input for compare_runs.py
        (run_dir / f"{arm}_scores.txt").write_text("\n".join(str(r.correct) for r in results) + "\n")
        report.extend(summarize(results, arm))
        print("\n".join(report[-1:]), flush=True)

    (run_dir / f"summary_{'_'.join(arguments.arms)}.txt").write_text("\n".join(report) + "\n")
    print("\n".join(report))
    print(f"-> {run_dir}")


if __name__ == "__main__":
    main()
