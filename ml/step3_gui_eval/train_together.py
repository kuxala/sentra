"""
STEP 3f — Fine-tune the vision model on Together AI (LoRA), with a hard spend cap.

  launch    upload train/valid files, get Together's price estimate, refuse if above the cap, start the job
  status    print job state, token count and price
  download  fetch the merged checkpoint (.tar.zst) for local MLX conversion

Run:
  ./.venv-vlm/bin/python -I step3_gui_eval/train_together.py launch
  ./.venv-vlm/bin/python -I step3_gui_eval/train_together.py status
  ./.venv-vlm/bin/python -I step3_gui_eval/train_together.py download
"""
from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path

from together import Together

LAB_DIR = Path(__file__).resolve().parent.parent
TOGETHER_DIR = LAB_DIR / "data" / "gui_train" / "together"
STATE_FILE = LAB_DIR / "runs" / "together_job.json"
MODEL = "Qwen/Qwen3.5-4B"
SPEND_CAP_USD = 10.0
HYPERPARAMETERS = {
    "n_epochs": 2, "n_evals": 4, "learning_rate": 1e-4, "warmup_ratio": 0.05,
    "lora": True, "lora_r": 16, "lora_alpha": 32, "train_vision": False, "train_on_inputs": False,
    "random_seed": 7, "suffix": "gui-grounding-rehearsal",
}


def make_client() -> Together:
    for line in (LAB_DIR / ".env").read_text().splitlines():
        if "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip())
    return Together(project_id=os.environ["TOGETHER_PROJECT_ID"])


LORA_SFT_USD_PER_MILLION = 0.34  # Qwen3.5 4B, together.ai/pricing, checked 2026-11-27
WORST_CASE_TOKENS_PER_ROW = 4 * 1601 + 100  # 2x2 image tiles (largest bill Together uses for an image) + text


def worst_case_price() -> float:
    rows = {split: sum(1 for _ in open(TOGETHER_DIR / f"{split}.jsonl")) for split in ("train", "valid")}
    tokens = (rows["train"] * HYPERPARAMETERS["n_epochs"] + rows["valid"] * HYPERPARAMETERS["n_evals"]) * WORST_CASE_TOKENS_PER_ROW
    return max(4.0, tokens / 1e6 * LORA_SFT_USD_PER_MILLION)


def launch(client: Together, train_file_id: str | None, valid_file_id: str | None) -> None:
    if not train_file_id:
        train_file_id = client.files.upload(TOGETHER_DIR / "train.jsonl", purpose="fine-tune", check=True).id
        valid_file_id = client.files.upload(TOGETHER_DIR / "valid.jsonl", purpose="fine-tune", check=True).id
    print(f"files train={train_file_id} valid={valid_file_id}")

    # The estimate is only available after Together validates the uploaded files server-side.
    estimate_dict: dict = {}
    for _ in range(60):
        estimate = client.fine_tuning.estimate_price(
            training_file=train_file_id, validation_file=valid_file_id, model=MODEL,
            n_epochs=HYPERPARAMETERS["n_epochs"], n_evals=HYPERPARAMETERS["n_evals"],
            training_method={"method": "sft"},
            training_type={"type": "Lora", "lora_r": HYPERPARAMETERS["lora_r"], "lora_alpha": HYPERPARAMETERS["lora_alpha"]},
        )
        estimate_dict = estimate.model_dump() if hasattr(estimate, "model_dump") else dict(estimate)
        if estimate_dict.get("estimation_available", True) or "not_validated" not in str(estimate_dict.get("unavailable_reason")):
            break
        time.sleep(20)
    print("estimate:", json.dumps(estimate_dict, default=str))
    price = float(estimate_dict.get("estimated_total_price") or 0)
    if not estimate_dict.get("estimation_available", True) and estimate_dict.get("unavailable_reason") == "multimodal_dataset":
        price = worst_case_price()
        print(f"Together cannot estimate multimodal jobs; worst-case bound = ${price:.2f}")
    if price <= 0 or price > SPEND_CAP_USD:
        raise SystemExit(f"refusing to launch: estimated price ${price:.2f} is outside (0, ${SPEND_CAP_USD:.2f}]")

    job = client.fine_tuning.create(training_file=train_file_id, validation_file=valid_file_id, model=MODEL, **HYPERPARAMETERS)
    STATE_FILE.parent.mkdir(exist_ok=True)
    STATE_FILE.write_text(json.dumps({"job_id": job.id, "model": MODEL, "estimate_usd": price,
                                      "train_file": train_file_id, "valid_file": valid_file_id,
                                      "hyperparameters": HYPERPARAMETERS}, indent=1))
    print(f"launched {job.id} (estimated ${price:.2f})")


def status(client: Together) -> None:
    state = json.loads(STATE_FILE.read_text())
    job = client.fine_tuning.retrieve(state["job_id"])
    data = job.model_dump()
    keep = ["id", "status", "total_price", "token_count", "epochs_completed", "evals_completed", "output_name",
            "model_object_name", "adapter_object_name"]
    print(json.dumps({k: data.get(k) for k in keep}, default=str))
    # total_price is reported in billionths of a dollar (4000000000 = $4.00, the minimum charge)
    price = float(data.get("total_price") or 0) / 1e9
    print(f"price_usd={price:.2f}")
    if price > SPEND_CAP_USD and data.get("status") not in ("completed", "cancelled", "error"):
        client.fine_tuning.cancel(id=state["job_id"])
        print(f"CANCELLED: real price ${price:.2f} exceeds cap ${SPEND_CAP_USD:.2f}")
    for event in (data.get("events") or [])[-5:]:
        print(" ", event.get("created_at"), event.get("message"))


def download(client: Together) -> None:
    state = json.loads(STATE_FILE.read_text())
    out_dir = LAB_DIR / "models" / "together_merged"
    out_dir.mkdir(parents=True, exist_ok=True)
    response = client.fine_tuning.content(ft_id=state["job_id"], checkpoint="merged")
    response.write_to_file(out_dir / "model.tar.zst")
    print(f"-> {out_dir / 'model.tar.zst'}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["launch", "status", "download"])
    parser.add_argument("--train-file", default=None, help="reuse an uploaded file id")
    parser.add_argument("--valid-file", default=None)
    arguments = parser.parse_args()
    client = make_client()
    if arguments.command == "launch":
        launch(client, arguments.train_file, arguments.valid_file)
    else:
        {"status": status, "download": download}[arguments.command](client)


if __name__ == "__main__":
    main()
