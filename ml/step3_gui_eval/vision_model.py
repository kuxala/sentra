"""
Shared vision-model helpers: prompt format, output parsing, and click grading with the hit map.

Qwen3-VL's native grounding format is {"point_2d": [x, y]} with x, y relative to the image on a
0-1000 scale (Qwen3-VL cookbook, 2d_grounding). Training targets use the same format, so the base
model and the fine-tuned model are asked the same question in the same words.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

BASE_MODEL = "mlx-community/Qwen3-VL-2B-Instruct-4bit"
POINT_PATTERN = re.compile(r'"?point_2d"?\s*:\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]')


def build_prompt(instruction: str) -> str:
    return (
        "This is a screenshot of a web page. "
        f"Task: {instruction}\n"
        'Output the point to click as JSON: {"point_2d": [x, y]}, '
        "with x and y relative to the image on a 0-1000 scale. Output only the JSON."
    )


def build_target(center: list[int], image_size: list[int]) -> str:
    x = round(center[0] / image_size[0] * 1000)
    y = round(center[1] / image_size[1] * 1000)
    return json.dumps({"point_2d": [x, y]})


@dataclass
class ClickPoint:
    x_px: float
    y_px: float


def parse_point(output: str, image_size: list[int]) -> ClickPoint | None:
    match = POINT_PATTERN.search(output)
    if not match:
        return None
    x, y = float(match.group(1)), float(match.group(2))
    return ClickPoint(x / 1000 * image_size[0], y / 1000 * image_size[1])


def load_targets(page_dir: Path) -> list[dict]:
    return json.loads((page_dir / "targets.json").read_text())


def hit_target_index(targets: list[dict], point: ClickPoint) -> int:
    """Index of the smallest clickable box containing the point (-1 = no tracked target there).
    Smallest wins so a marker inside a larger clickable card resolves to the marker."""
    best_index, best_area = -1, float("inf")
    for index, target in enumerate(targets):
        left, top, width, height = target["box"]
        if left <= point.x_px <= left + width and top <= point.y_px <= top + height and width * height < best_area:
            best_index, best_area = index, width * height
    return best_index
