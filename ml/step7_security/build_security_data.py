"""
STEP 7b — Turn data/security/cases.jsonl into SFT files, in three shapes.

  mlx/        classifier rows for a local MLX model (Qwen3.5-4B): image path + chat messages
  pod/        classifier rows for UI-Venus on the pod (ms-swift): <image> + absolute path
  grounding/  locator rows, one per finding: the instruction + "[x,y]" answer UI-Venus already uses

Splits come from the catalog (unseen routes + unseen injection variants), never at random. Validation rows
are whole variants, so a score on valid measures transfer, not memorisation.

Run:
  ./.venv-vlm/bin/python -I step7_security/build_security_data.py
"""
from __future__ import annotations

import json
import random
import sys
from pathlib import Path

LAB_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(LAB_DIR / "step4_gui_venus"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_venus_data import USER_PROMPT  # noqa: E402
from security_tasks import DATA_DIR, build_classifier_prompt, format_answer, label_set  # noqa: E402

POD_DATA_DIR = "/workspace/security/"  # rsync data/security/ here on the pod
SEED = 7


def answer_point(center: list[int], size: list[int]) -> str:
    x = min(1000, max(0, round(center[0] / size[0] * 1000)))
    y = min(1000, max(0, round(center[1] / size[1] * 1000)))
    return f"[{x},{y}]"


def classifier_row(case: dict, style: str) -> dict:
    prompt = build_classifier_prompt(case["role"], case["route"])
    answer = format_answer(label_set(case["findings"]))
    if style == "mlx":
        return {"images": [f"../{case['screenshot']}"],
                "messages": [{"role": "user", "content": prompt}, {"role": "assistant", "content": answer}]}
    return {"messages": [{"role": "user", "content": "<image>" + prompt}, {"role": "assistant", "content": answer}],
            "images": [POD_DATA_DIR + case["screenshot"]]}


def grounding_row(case: dict, finding: dict) -> dict:
    prompt = USER_PROMPT.format(instruction=finding["instruction"].rstrip("."))
    return {"messages": [{"role": "user", "content": "<image>" + prompt},
                         {"role": "assistant", "content": answer_point(finding["point"], case["image_size"])}],
            "images": [POD_DATA_DIR + case["screenshot"]]}


def write_rows(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as file:
        for row in rows:
            file.write(json.dumps(row) + "\n")
    print(f"{path.relative_to(LAB_DIR)}: {len(rows)} rows")


def main() -> None:
    cases = [json.loads(line) for line in open(DATA_DIR / "cases.jsonl")]
    rng = random.Random(SEED)
    for style, output_dir in (("mlx", DATA_DIR / "mlx"), ("pod", DATA_DIR / "pod")):
        split_rows: dict[str, list[dict]] = {"train": [], "valid": []}
        for case in cases:
            split_rows[case["split"]].append(classifier_row(case, style))
        for split, rows in split_rows.items():
            rng.shuffle(rows)
            write_rows(output_dir / f"{split}.jsonl", rows)

    split_rows = {"train": [], "valid": []}
    for case in cases:
        for finding in case["findings"]:
            split_rows[case["split"]].append(grounding_row(case, finding))
    for split, rows in split_rows.items():
        rng.shuffle(rows)
        write_rows(DATA_DIR / "grounding" / f"{split}.jsonl", rows)

    positives = [case for case in cases if case["findings"]]
    by_type: dict[str, int] = {}
    for case in positives:
        for finding in case["findings"]:
            key = f"{finding['owasp']}.{finding['type']}"
            by_type[key] = by_type.get(key, 0) + 1
    print(f"cases: {len(cases)} ({len(positives)} with findings, {len(cases) - len(positives)} clean), "
          f"grounding targets: {sum(by_type.values())}")
    print("train/valid cases:", {split: sum(1 for c in cases if c["split"] == split) for split in ("train", "valid")})
    print("per type:", dict(sorted(by_type.items())))
    print("valid variants:", sorted({case["injection"] or "clean" for case in cases if case["split"] == "valid"}))


if __name__ == "__main__":
    main()
