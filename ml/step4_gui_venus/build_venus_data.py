"""
STEP 4a — Build UI-Venus fine-tuning data (ms-swift format) and the eval file for the GPU pod.

Train data comes only from the TRAIN routes (data/gui_train), never from eval routes.
  1. every sampled train case (template + screenshot-written instructions)        -> as before
  2. every other labelled target on the train screenshots, with a template instruction -> more labels, no new capture
  3. 5 random crops/zooms per chart/map (SVG) target, coordinates recomputed        -> 72 -> ~430 chart examples

Prompt and answer format follow UI-Venus' own grounding prompt: "[x,y]" on a 0-1000 relative scale.

Run:
  ./.venv-vlm/bin/python -I step4_gui_venus/build_venus_data.py
"""
from __future__ import annotations

import json
import random
import shutil
from dataclasses import dataclass
from pathlib import Path

from PIL import Image

LAB_DIR = Path(__file__).resolve().parent.parent
TRAIN_DIR = LAB_DIR / "data" / "gui_train"
EVAL_DIR = LAB_DIR / "data" / "gui_eval"
OUT_DIR = LAB_DIR / "data" / "venus_pod"  # uploaded to the pod as-is
SEED = 7
SVG_CROPS_PER_TARGET = 5
POD_DATA_DIR = "/workspace/data/"
VALIDATION_ROUTES = {"/contractors", "/country-profiles/brazil", "/country-profiles/south-korea",
                     "/iran-war-casualties", "/research/germany-defense-spending-2026"}  # same split as step 3

USER_PROMPT = (
    "Output the center point of the position corresponding to the following instruction: \n"
    "{instruction}. \n\n"
    "The output should just be the coordinates of a point, in the format [x,y]. "
    "Additionally, if the task is infeasible (e.g., the task is not related to the image), "
    "the output should be [-1,-1]."
)


@dataclass
class Example:
    image: str  # path relative to OUT_DIR
    instruction: str
    center: tuple[float, float]
    size: tuple[int, int]
    route: str
    source: str


def answer(center: tuple[float, float], size: tuple[int, int]) -> str:
    x = min(1000, max(0, round(center[0] / size[0] * 1000)))
    y = min(1000, max(0, round(center[1] / size[1] * 1000)))
    return f"[{x},{y}]"


def to_swift_row(example: Example) -> dict:
    return {
        "messages": [
            {"role": "user", "content": "<image>" + USER_PROMPT.format(instruction=example.instruction.rstrip("."))},
            {"role": "assistant", "content": answer(example.center, example.size)},
        ],
        "images": [POD_DATA_DIR + example.image],  # ms-swift wants absolute paths; data lands here on the pod
    }


def page_image(page_id: str) -> str:
    return f"train_pages/{page_id}/screenshot.png"


def sampled_cases() -> list[Example]:
    examples = []
    for case in map(json.loads, open(TRAIN_DIR / "cases.jsonl")):
        if case["group"] == "negative" or not case["target_center"]:
            continue
        examples.append(Example(page_image(case["page_id"]), case["instruction"], tuple(case["target_center"]),
                                tuple(case["image_size"]), case["route"], f"case_{case['instruction_source']}"))
    return examples


def unused_targets(used: set[tuple[str, int]], page_routes: dict[str, tuple[str, tuple[int, int]]]) -> list[Example]:
    examples = []
    for page_id, (route, size) in page_routes.items():
        targets = json.loads((TRAIN_DIR / "pages" / page_id / "targets.json").read_text())
        for index, target in enumerate(targets):
            if (page_id, index) in used or not target["text"] or len(target["text"]) > 60:
                continue
            description = f'the "{target["text"]}" marker on the chart' if target["in_svg"] else f'"{target["text"]}"'
            examples.append(Example(page_image(page_id), f"Click {description}", tuple(target["center"]), size, route, "extra_target"))
    return examples


def svg_crops(page_routes: dict[str, tuple[str, tuple[int, int]]], rng: random.Random) -> list[Example]:
    crop_dir = OUT_DIR / "train_crops"
    crop_dir.mkdir(parents=True, exist_ok=True)
    examples = []
    for page_id, (route, size) in page_routes.items():
        targets = json.loads((TRAIN_DIR / "pages" / page_id / "targets.json").read_text())
        image = Image.open(TRAIN_DIR / "pages" / page_id / "screenshot.png").convert("RGB")
        for index, target in enumerate(targets):
            if not target["in_svg"]:
                continue
            left, top, width, height = target["box"]
            for crop_number in range(SVG_CROPS_PER_TARGET):
                scale = rng.uniform(0.45, 0.85)
                crop_w, crop_h = int(size[0] * scale), int(size[1] * scale)
                # crop window must fully contain the target box; skip when it cannot (target too big or off-screen)
                x_low, x_high = max(0, left + width - crop_w), min(left, size[0] - crop_w)
                y_low, y_high = max(0, top + height - crop_h), min(top, size[1] - crop_h)
                if x_low > x_high or y_low > y_high:
                    continue
                x0, y0 = rng.randint(int(x_low), int(x_high)), rng.randint(int(y_low), int(y_high))
                crop = image.crop((x0, y0, x0 + crop_w, y0 + crop_h))
                zoom = rng.choice([1.0, 1.0, 1.5])
                if zoom != 1.0:
                    crop = crop.resize((int(crop_w * zoom), int(crop_h * zoom)), Image.LANCZOS)
                name = f"{page_id}_t{index}_c{crop_number}.png"
                crop.save(crop_dir / name)
                center = ((target["center"][0] - x0) * zoom, (target["center"][1] - y0) * zoom)
                examples.append(Example(f"train_crops/{name}", f'Click the "{target["text"]}" marker on the chart',
                                        center, crop.size, route, "svg_crop"))
    return examples


def main() -> None:
    rng = random.Random(SEED)
    if OUT_DIR.exists():
        shutil.rmtree(OUT_DIR)
    OUT_DIR.mkdir(parents=True)
    shutil.copytree(TRAIN_DIR / "pages", OUT_DIR / "train_pages", ignore=shutil.ignore_patterns("boxed_*", "snapshot.txt"))
    shutil.copytree(EVAL_DIR / "pages", OUT_DIR / "eval_pages", ignore=shutil.ignore_patterns("boxed_*", "snapshot.txt"))

    cases = [json.loads(line) for line in open(TRAIN_DIR / "cases.jsonl")]
    page_routes = {c["page_id"]: (c["route"], tuple(c["image_size"])) for c in cases}
    used = {(c["page_id"], c["target_index"]) for c in cases}

    examples = sampled_cases() + unused_targets(used, page_routes) + svg_crops(page_routes, rng)
    rng.shuffle(examples)
    counts: dict[str, dict[str, int]] = {"train": {}, "valid": {}}
    with open(OUT_DIR / "train.jsonl", "w") as train_file, open(OUT_DIR / "valid.jsonl", "w") as valid_file:
        for example in examples:
            split = "valid" if example.route in VALIDATION_ROUTES else "train"
            (valid_file if split == "valid" else train_file).write(json.dumps(to_swift_row(example)) + "\n")
            counts[split][example.source] = counts[split].get(example.source, 0) + 1

    with open(OUT_DIR / "eval.jsonl", "w") as eval_file:
        for case in map(json.loads, open(EVAL_DIR / "cases.jsonl")):
            if case["group"] == "negative":
                continue
            eval_file.write(json.dumps({
                "case_id": case["case_id"], "image": f"eval_pages/{case['page_id']}/screenshot.png",
                "prompt": USER_PROMPT.format(instruction=case["instruction"].rstrip(".")),
            }) + "\n")

    for split, by_source in counts.items():
        print(split, sum(by_source.values()), by_source)
    print(f"eval rows: {sum(1 for _ in open(OUT_DIR / 'eval.jsonl'))}")


if __name__ == "__main__":
    main()
