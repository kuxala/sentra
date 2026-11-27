"""
STEP 3e — Score a local vision model (base or fine-tuned) on the eval cases.

Input: screenshot + instruction. Output: {"point_2d": [x, y]} on a 0-1000 scale.
Correct when the click point lands in the smallest clickable box that is the target.
Negative cases are skipped: the vision fallback is only called when a click target exists.

Run:
  ./.venv-vlm/bin/python step3_gui_eval/run_vision_eval.py --arm qwen_base --model models/qwen35_4b_base_4bit --run-dir runs/<id>
  ./.venv-vlm/bin/python step3_gui_eval/run_vision_eval.py --arm qwen_ft --model models/qwen35_4b_ft_4bit --run-dir runs/<id>
"""
from __future__ import annotations

import argparse
import json
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from mlx_vlm import generate, load
from mlx_vlm.prompt_utils import apply_chat_template

from vision_model import build_prompt, hit_target_index, load_targets, parse_point

LAB_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = LAB_DIR / "data" / "gui_eval"


@dataclass
class VisionResult:
    case_id: str
    arm: str
    group: str
    instruction_source: str
    viewport: str
    raw_output: str
    point_px: list[float]
    hit_index: int
    correct: int
    answer: str
    latency_ms: int
    prompt_tokens: int


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--arm", required=True)
    parser.add_argument("--model", required=True, help="local MLX model dir (base or merged fine-tune)")
    parser.add_argument("--adapter", default=None)
    parser.add_argument("--run-dir", required=True)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--resume", action="store_true", help="skip cases already in the arm's jsonl and append")
    parser.add_argument("--cooldown", type=float, default=0.0, help="seconds to pause after each case (keeps the chip cool)")
    arguments = parser.parse_args()

    cases = [json.loads(line) for line in open(DATA_DIR / "cases.jsonl")]
    cases = [c for c in cases if c["group"] != "negative"]
    if arguments.limit:
        cases = cases[: arguments.limit]
    output_path = LAB_DIR / arguments.run_dir / f"{arguments.arm}.jsonl"
    done_ids = {json.loads(line)["case_id"] for line in open(output_path)} if arguments.resume and output_path.exists() else set()
    cases = [c for c in cases if c["case_id"] not in done_ids]
    print(f"{len(done_ids)} cases already done, {len(cases)} to run", flush=True)
    model, processor = load(str(LAB_DIR / arguments.model), adapter_path=str(LAB_DIR / arguments.adapter) if arguments.adapter else None)

    # warm-up so the first case does not carry compile/cache cost
    first = cases[0]
    warm_prompt = apply_chat_template(processor, model.config, build_prompt(first["instruction"]), num_images=1, enable_thinking=False)
    generate(model, processor, warm_prompt, [str(DATA_DIR / "pages" / first["page_id"] / "screenshot.png")], max_tokens=24, temperature=0.0, verbose=False)

    run_dir = LAB_DIR / arguments.run_dir
    run_dir.mkdir(parents=True, exist_ok=True)
    results: list[VisionResult] = []
    with open(output_path, "a" if arguments.resume else "w") as file:
        for number, case in enumerate(cases, 1):
            page_dir = DATA_DIR / "pages" / case["page_id"]
            prompt = apply_chat_template(processor, model.config, build_prompt(case["instruction"]), num_images=1, enable_thinking=False)
            started = time.monotonic()
            output = generate(model, processor, prompt, [str(page_dir / "screenshot.png")], max_tokens=40, temperature=0.0, verbose=False)
            latency_ms = int((time.monotonic() - started) * 1000)
            point = parse_point(output.text, case["image_size"])
            hit = hit_target_index(load_targets(page_dir), point) if point else -1
            result = VisionResult(
                case["case_id"], arguments.arm, case["group"], case["instruction_source"], case["viewport"],
                output.text[:200], [round(point.x_px), round(point.y_px)] if point else [], hit,
                int(point is not None and hit == case["target_index"]), "POINT" if point else "INVALID",
                latency_ms, output.prompt_tokens,
            )
            results.append(result)
            file.write(json.dumps(asdict(result)) + "\n")
            file.flush()
            if arguments.cooldown:
                time.sleep(arguments.cooldown)
            if number % 10 == 0:
                accuracy = sum(r.correct for r in results) / len(results)
                print(f"{arguments.arm} {number}/{len(cases)} acc={accuracy:.1%}", flush=True)
    accuracy = sum(r.correct for r in results) / len(results)
    print(f"{arguments.arm} done: {sum(r.correct for r in results)}/{len(results)} = {accuracy:.1%}")


if __name__ == "__main__":
    main()
