#!/bin/bash
# Runs ON THE GPU POD (started by runpod_ctl.py). Every stage logs to /workspace/job.log.
#   1. install vLLM + ms-swift, download UI-Venus-1.5 2B and 8B
#   2. zero-shot eval of both
#   3. LoRA fine-tune 8B on our data (vision tower trainable), merge, eval
#   4. same for 2B (the Mac-sized model), keep the merged 2B for download
set -euo pipefail
cd /workspace
export HF_HOME=/workspace/hf PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True IMAGE_MAX_TOKEN_NUM=1600
export PIP_BREAK_SYSTEM_PACKAGES=1  # disposable container; Ubuntu 24.04 blocks system pip otherwise
stage() { echo "=== $(date +%H:%M:%S) $*"; }

if [ "${SKIP_SETUP:-0}" != "1" ]; then
stage "install"
python -m pip install -q "vllm>=0.11" "ms-swift" qwen_vl_utils "huggingface_hub[hf_transfer]"
export HF_HUB_ENABLE_HF_TRANSFER=1

stage "download models"
hf_dl() { hf download "$1" --local-dir "$2" 2>/dev/null || huggingface-cli download "$1" --local-dir "$2"; }
hf_dl inclusionAI/UI-Venus-1.5-8B models/UI-Venus-1.5-8B
hf_dl inclusionAI/UI-Venus-1.5-2B models/UI-Venus-1.5-2B

stage "zero-shot eval"
python pod_eval.py --model models/UI-Venus-1.5-2B --arm venus2b_zs
python pod_eval.py --model models/UI-Venus-1.5-8B --arm venus8b_zs
fi
export HF_HUB_ENABLE_HF_TRANSFER=1

# ms-swift (training) and vLLM (eval) need incompatible huggingface_hub/datasets versions: switch per step
use_train_env() { python -m pip install -q "datasets>=4.0,<4.8.5" "huggingface_hub<2" >/dev/null 2>&1; }
use_infer_env() { python -m pip install -q "huggingface_hub>=2.0.0" >/dev/null 2>&1; }

train_and_eval() {  # $1 = size (2B|8B), $2 = arm name
  stage "fine-tune $1"
  use_train_env
  swift sft \
    --model models/UI-Venus-1.5-$1 --model_type qwen3_vl \
    --dataset data/train.jsonl --val_dataset data/valid.jsonl \
    --tuner_type lora --lora_rank 16 --lora_alpha 32 --target_modules all-linear \
    --freeze_vit false --freeze_aligner false \
    --torch_dtype bfloat16 --num_train_epochs 2 --learning_rate 1e-4 --warmup_ratio 0.05 \
    --per_device_train_batch_size 1 --per_device_eval_batch_size 1 --gradient_accumulation_steps 8 \
    --gradient_checkpointing true --max_length 4096 \
    --eval_steps 100 --save_steps 100 --save_total_limit 1 --logging_steps 10 \
    --dataloader_num_workers 4 --dataset_num_proc 4 --seed 7 \
    --output_dir output/venus$1
  ckpt=$(ls -dt output/venus$1/*/checkpoint-* | head -1)
  stage "merge $1 ($ckpt)"
  swift export --adapters "$ckpt" --merge_lora true
  stage "eval $1 fine-tuned"
  use_infer_env
  python pod_eval.py --model "${ckpt}-merged" --arm "$2"
  mkdir -p results/adapters && cp -r "$ckpt" "results/adapters/venus$1"
  echo "${ckpt}-merged" > "results/merged_path_$1.txt"
}

train_and_eval 8B venus8b_ft
train_and_eval 2B venus2b_ft
stage "JOB DONE"
touch /workspace/JOB_DONE
