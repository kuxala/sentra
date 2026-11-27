"""
STEP 3d — Turn data/gui_train/cases.jsonl into MLX-VLM SFT files.

Row: {"images": [screenshot], "messages": [user: prompt+instruction, assistant: {"point_2d": [x, y]}]}
Target point = centre of the target's clickable unit, on Qwen3-VL's 0-1000 relative scale.
Validation is split by ROUTE (whole screens held out), never by row.

Run:
  ./.venv-vlm/bin/python -I step3_gui_eval/build_training_data.py
"""
from __future__ import annotations

import base64
import io
import json
import random
import sys
from pathlib import Path

from PIL import Image

LAB_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
from vision_model import build_prompt, build_target  # noqa: E402

TRAIN_DIR = LAB_DIR / "data" / "gui_train"
OUT_DIR = TRAIN_DIR / "mlx"
VALIDATION_ROUTE_COUNT = 5
SEED = 7


def main() -> None:
    cases = [json.loads(line) for line in open(TRAIN_DIR / "cases.jsonl")]
    cases = [c for c in cases if c["group"] != "negative" and c["target_center"]]
    routes = sorted({c["route"] for c in cases})
    rng = random.Random(SEED)
    validation_routes = set(rng.sample(routes, VALIDATION_ROUTE_COUNT))

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    counts = {"train": 0, "valid": 0}
    rows_by_split: dict[str, list[dict]] = {"train": [], "valid": []}
    for case in cases:
        split = "valid" if case["route"] in validation_routes else "train"
        rows_by_split[split].append({
            "images": [f"../pages/{case['page_id']}/screenshot.png"],
            "messages": [
                {"role": "user", "content": build_prompt(case["instruction"])},
                {"role": "assistant", "content": build_target(case["target_center"], case["image_size"])},
            ],
        })
    for split, rows in rows_by_split.items():
        rng.shuffle(rows)
        with open(OUT_DIR / f"{split}.jsonl", "w") as file:
            for row in rows:
                file.write(json.dumps(row) + "\n")
        counts[split] = len(rows)
    print(f"train={counts['train']} valid={counts['valid']} validation routes={sorted(validation_routes)}")
    print(f"pages used: {len({c['page_id'] for c in cases})}")
    write_together_files(rows_by_split)


def encode_screenshot(relative_path: str, cache: dict[str, str]) -> str:
    """Together wants base64 data URLs inside the user message. JPEG q90 keeps the file small."""
    if relative_path not in cache:
        image = Image.open(OUT_DIR / relative_path).convert("RGB")
        buffer = io.BytesIO()
        image.save(buffer, format="JPEG", quality=90)
        cache[relative_path] = "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode()
    return cache[relative_path]


def write_together_files(rows_by_split: dict[str, list[dict]]) -> None:
    together_dir = TRAIN_DIR / "together"
    together_dir.mkdir(parents=True, exist_ok=True)
    cache: dict[str, str] = {}
    for split, rows in rows_by_split.items():
        with open(together_dir / f"{split}.jsonl", "w") as file:
            for row in rows:
                user_text, assistant_text = row["messages"][0]["content"], row["messages"][1]["content"]
                file.write(json.dumps({"messages": [
                    {"role": "user", "content": [
                        {"type": "image_url", "image_url": {"url": encode_screenshot(row["images"][0], cache)}},
                        {"type": "text", "text": user_text},
                    ]},
                    {"role": "assistant", "content": [{"type": "text", "text": assistant_text}]},
                ]}) + "\n")
        size_mb = (together_dir / f"{split}.jsonl").stat().st_size / 1e6
        print(f"together/{split}.jsonl: {len(rows)} rows, {size_mb:.0f} MB")


if __name__ == "__main__":
    main()
