"""
STEP 6b — Check the OpenAI-compatible client and how one shared model server behaves under N concurrent callers.

Sends stored eval screenshots (no browser) through OpenAIEndpointLocator at CLICK_MODEL_URL with 1..N threads,
and reports per-request latency, throughput and whether answers match the stored grading.
Each thread stands in for one browser in a grid that shares the model.

Run (server must already be up, e.g. `python -m mlx_vlm.server --host 127.0.0.1 --port 8090 --model models/venus2b_ft_mlx`):
  CLICK_MODEL_URL=http://127.0.0.1:8090/v1 ./.venv-vlm/bin/python step6_click_race/probe_endpoint.py --levels 1 2 4 --requests 8
"""
from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from locator import OpenAIEndpointLocator, PromptFormat

LAB_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(LAB_DIR / "step3_gui_eval"))
from vision_model import ClickPoint, hit_target_index, load_targets  # noqa: E402

DATA_DIR = LAB_DIR / "data" / "gui_eval"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--format", choices=["venus", "qwen"], default="venus")
    parser.add_argument("--viewport", choices=["desktop", "mobile"], default="desktop")
    parser.add_argument("--levels", type=int, nargs="+", default=[1, 2, 4])
    parser.add_argument("--requests", type=int, default=8, help="requests per concurrency level")
    arguments = parser.parse_args()
    prompt_format: PromptFormat = arguments.format

    locator = OpenAIEndpointLocator(os.environ["CLICK_MODEL_URL"], prompt_format, os.environ.get("CLICK_MODEL_NAME") or None)
    cases = [c for c in map(json.loads, open(DATA_DIR / "cases.jsonl"))
             if c["group"] != "negative" and c["viewport"] == arguments.viewport][: arguments.requests]
    stored_file = LAB_DIR / "runs" / "gui_eval_v2" / ("venus2b_ft.jsonl" if prompt_format == "venus" else "qwen35_ft.jsonl")
    stored = {r["case_id"]: r["correct"] for r in map(json.loads, open(stored_file))}
    print(f"stored-eval hits on these {len(cases)} cases: {sum(stored[c['case_id']] for c in cases)}", flush=True)

    def one(case: dict) -> tuple[float, int]:
        page_dir = DATA_DIR / "pages" / case["page_id"]
        started = time.monotonic()
        result = locator.locate((page_dir / "screenshot.png").read_bytes(), case["instruction"])
        latency = time.monotonic() - started
        hit = hit_target_index(load_targets(page_dir), ClickPoint(result.point.x, result.point.y)) if result.point else -1
        return latency, int(hit == case["target_index"])

    one(cases[0])  # warm-up
    for level in arguments.levels:
        started = time.monotonic()
        with ThreadPoolExecutor(max_workers=level) as pool:
            rows = list(pool.map(one, cases))
        wall = time.monotonic() - started
        latencies = [latency for latency, _ in rows]
        print(json.dumps({"locator": locator.name, "viewport": arguments.viewport, "concurrency": level,
                          "requests": len(rows), "wall_s": round(wall, 2), "steps_per_s": round(len(rows) / wall, 3),
                          "latency_median_s": round(statistics.median(latencies), 2), "latency_worst_s": round(max(latencies), 2),
                          "hits": sum(hit for _, hit in rows)}), flush=True)


if __name__ == "__main__":
    main()
