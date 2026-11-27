"""
STEP 4c — Grade raw UI-Venus outputs from the pod with the same click-based grading as every other arm.

UI-Venus answers "[x,y]" on a 0-1000 scale ("[-1,-1]" = infeasible, graded as a miss).
Writes runs/gui_eval_v2/<arm>.jsonl in the same schema as run_vision_eval.py, so make_report.py picks it up.

Run:
  ./.venv-vlm/bin/python step4_gui_venus/grade_pod_results.py
"""
from __future__ import annotations

import json
import re
import sys
from dataclasses import asdict
from pathlib import Path

LAB_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(LAB_DIR / "step3_gui_eval"))
from run_vision_eval import VisionResult  # noqa: E402
from vision_model import ClickPoint, hit_target_index, load_targets  # noqa: E402

RAW_DIR = LAB_DIR / "runs" / "venus_pod_results"
EVAL_DIR = LAB_DIR / "data" / "gui_eval"
OUT_DIR = LAB_DIR / "runs" / "gui_eval_v2"
POINT = re.compile(r"\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]")


def main() -> None:
    cases = {c["case_id"]: c for c in map(json.loads, open(EVAL_DIR / "cases.jsonl"))}
    for raw_file in sorted(RAW_DIR.glob("*.raw.jsonl")):
        arm = raw_file.name.removesuffix(".raw.jsonl")
        results = []
        for row in map(json.loads, open(raw_file)):
            case = cases[row["case_id"]]
            match = POINT.search(row["raw_output"])
            point = None
            if match and float(match.group(1)) >= 0 and float(match.group(2)) >= 0:
                width, height = case["image_size"]
                point = ClickPoint(float(match.group(1)) / 1000 * width, float(match.group(2)) / 1000 * height)
            page_dir = EVAL_DIR / "pages" / case["page_id"]
            hit = hit_target_index(load_targets(page_dir), point) if point else -1
            results.append(VisionResult(
                case["case_id"], arm, case["group"], case["instruction_source"], case["viewport"], row["raw_output"][:200],
                [round(point.x_px), round(point.y_px)] if point else [], hit,
                int(point is not None and hit == case["target_index"]), "POINT" if point else "INVALID",
                row["latency_ms"], row["prompt_tokens"],
            ))
        with open(OUT_DIR / f"{arm}.jsonl", "w") as file:
            for result in results:
                file.write(json.dumps(asdict(result)) + "\n")
        groups: dict[str, list[int]] = {}
        for result in results:
            groups.setdefault(result.group, []).append(result.correct)
        latencies = sorted(r.latency_ms for r in results)
        summary = " ".join(f"{g}={sum(v)}/{len(v)}" for g, v in sorted(groups.items()))
        print(f"{arm:12s} all={sum(r.correct for r in results)}/{len(results)} {summary} "
              f"p50={latencies[len(latencies) // 2]}ms invalid={sum(r.answer == 'INVALID' for r in results)}")


if __name__ == "__main__":
    main()
