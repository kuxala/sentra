"""
Runs ON THE GPU POD. Zero-shot or fine-tuned UI-Venus on the eval cases with vLLM.

One request at a time (batch size 1) so latency is what a single agent step would see.
Writes raw outputs; grading happens locally (step4_gui_venus/grade_pod_results.py).

Usage (on pod):  python pod_eval.py --model /workspace/models/UI-Venus-1.5-8B --arm venus8b_zs
"""
from __future__ import annotations

import argparse
import base64
import json
import time
from pathlib import Path

from vllm import LLM, SamplingParams

DATA_DIR = Path("/workspace/data")
RESULTS_DIR = Path("/workspace/results")
IMAGE_MAX_PIXELS = 1600 * 32 * 32  # same cap as training (IMAGE_MAX_TOKEN_NUM=1600); our screenshots are 1.3 MP


def data_url(path: Path) -> str:
    return "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--arm", required=True)
    arguments = parser.parse_args()

    llm = LLM(model=arguments.model, max_model_len=8192, limit_mm_per_prompt={"image": 1},
              mm_processor_kwargs={"max_pixels": IMAGE_MAX_PIXELS}, gpu_memory_utilization=0.85, seed=7)
    params = SamplingParams(temperature=0.0, max_tokens=24)
    rows = [json.loads(line) for line in open(DATA_DIR / "eval.jsonl")]

    def messages(row: dict) -> list[dict]:
        return [{"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": data_url(DATA_DIR / row["image"])}},
            {"type": "text", "text": row["prompt"]},
        ]}]

    llm.chat(messages(rows[0]), params, use_tqdm=False)  # warm-up
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    with open(RESULTS_DIR / f"{arguments.arm}.raw.jsonl", "w") as file:
        for row in rows:
            started = time.monotonic()
            output = llm.chat(messages(row), params, use_tqdm=False)[0]
            latency_ms = int((time.monotonic() - started) * 1000)
            file.write(json.dumps({"case_id": row["case_id"], "raw_output": output.outputs[0].text,
                                   "latency_ms": latency_ms, "prompt_tokens": len(output.prompt_token_ids)}) + "\n")
    print(f"{arguments.arm}: wrote {len(rows)} rows", flush=True)


if __name__ == "__main__":
    main()
