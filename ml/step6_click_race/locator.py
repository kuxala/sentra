"""
Click locator: one job, locate(screenshot_png_bytes, instruction) -> pixel point or None.

Two backends, same prompt and parsing as the eval for each model family:
  MlxLocator             in-process mlx_vlm on the Mac (used by drive_one.py today)
  OpenAIEndpointLocator  any OpenAI-compatible /v1/chat/completions with image input (what `vllm serve` exposes)

make_locator() picks the endpoint when CLICK_MODEL_URL is set (e.g. http://gpu-box:8000/v1), else MLX.
CLICK_MODEL_NAME names the served model (default: the first id from GET /models).

Prompt formats (reused, not rewritten):
  venus  step4_gui_venus/build_venus_data.USER_PROMPT, answer "[x,y]" on 0-1000, "[-1,-1]" = not found
         parsed with step4_gui_venus/grade_pod_results.POINT exactly as the pod results were graded
  qwen   step3_gui_eval/vision_model.build_prompt + parse_point, {"point_2d": [x, y]} on 0-1000
"""
from __future__ import annotations

import base64
import io
import json
import os
import sys
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Protocol

from PIL import Image

LAB_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(LAB_DIR / "step3_gui_eval"))
sys.path.insert(0, str(LAB_DIR / "step4_gui_venus"))
from build_venus_data import USER_PROMPT as VENUS_PROMPT  # noqa: E402
from grade_pod_results import POINT as VENUS_POINT  # noqa: E402
from vision_model import build_prompt as qwen_prompt  # noqa: E402
from vision_model import parse_point as qwen_parse  # noqa: E402

PromptFormat = Literal["venus", "qwen"]
MAX_TOKENS: dict[str, int] = {"venus": 24, "qwen": 40}  # pod_eval.py / run_vision_eval.py


@dataclass
class Point:
    x: float
    y: float


@dataclass
class LocateResult:
    point: Point | None
    raw_output: str
    prompt_tokens: int


class Locator(Protocol):
    name: str

    def locate(self, screenshot_png: bytes, instruction: str) -> LocateResult: ...


def build_instruction_prompt(prompt_format: PromptFormat, instruction: str) -> str:
    if prompt_format == "venus":
        return VENUS_PROMPT.format(instruction=instruction.rstrip("."))  # same as build_venus_data eval rows
    return qwen_prompt(instruction)


def parse_output(prompt_format: PromptFormat, output: str, image_size: tuple[int, int]) -> Point | None:
    width, height = image_size
    if prompt_format == "venus":
        match = VENUS_POINT.search(output)
        if not match or float(match.group(1)) < 0 or float(match.group(2)) < 0:
            return None
        return Point(float(match.group(1)) / 1000 * width, float(match.group(2)) / 1000 * height)
    parsed = qwen_parse(output, [width, height])
    return Point(parsed.x_px, parsed.y_px) if parsed else None


class MlxLocator:
    def __init__(self, model_dir: Path, prompt_format: PromptFormat) -> None:
        from mlx_vlm import load

        self.name = f"mlx:{model_dir.name}"
        self.prompt_format = prompt_format
        self.model, self.processor = load(str(model_dir))

    def locate(self, screenshot_png: bytes, instruction: str) -> LocateResult:
        from mlx_vlm import generate
        from mlx_vlm.prompt_utils import apply_chat_template

        image = Image.open(io.BytesIO(screenshot_png)).convert("RGB")
        # enable_thinking=False matters for Qwen3.5 (run_vision_eval.py); the UI-Venus template ignores it
        prompt = apply_chat_template(self.processor, self.model.config,
                                     build_instruction_prompt(self.prompt_format, instruction),
                                     num_images=1, enable_thinking=False)
        output = generate(self.model, self.processor, prompt, [image],
                          max_tokens=MAX_TOKENS[self.prompt_format], temperature=0.0, verbose=False)
        return LocateResult(parse_output(self.prompt_format, output.text, image.size), output.text, output.prompt_tokens)


class OpenAIEndpointLocator:
    """Message layout copied from pod_eval.py: image part first, then the text prompt; temperature 0."""

    def __init__(self, base_url: str, prompt_format: PromptFormat, model_name: str | None, timeout_s: float = 60) -> None:
        self.base_url = base_url.rstrip("/")
        self.prompt_format = prompt_format
        self.timeout_s = timeout_s
        self.model_name = model_name or self._first_model_id()
        self.name = f"endpoint:{self.model_name}"

    def _first_model_id(self) -> str:
        with urllib.request.urlopen(f"{self.base_url}/models", timeout=self.timeout_s) as response:
            return json.load(response)["data"][0]["id"]

    def locate(self, screenshot_png: bytes, instruction: str) -> LocateResult:
        image_size = Image.open(io.BytesIO(screenshot_png)).size
        body = {
            "model": self.model_name,
            "temperature": 0.0,
            "max_tokens": MAX_TOKENS[self.prompt_format],
            "messages": [{"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": "data:image/png;base64," + base64.b64encode(screenshot_png).decode()}},
                {"type": "text", "text": build_instruction_prompt(self.prompt_format, instruction)},
            ]}],
        }
        request = urllib.request.Request(f"{self.base_url}/chat/completions", data=json.dumps(body).encode(),
                                         headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(request, timeout=self.timeout_s) as response:
            reply = json.load(response)
        text = reply["choices"][0]["message"]["content"] or ""
        return LocateResult(parse_output(self.prompt_format, text, image_size), text,
                            int(reply.get("usage", {}).get("prompt_tokens", 0)))


def make_locator(model_dir: Path, prompt_format: PromptFormat) -> Locator:
    endpoint = os.environ.get("CLICK_MODEL_URL", "").strip()
    if endpoint:
        return OpenAIEndpointLocator(endpoint, prompt_format, os.environ.get("CLICK_MODEL_NAME") or None)
    return MlxLocator(model_dir, prompt_format)
