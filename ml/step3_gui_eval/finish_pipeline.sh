#!/bin/zsh
# STEP 3h — after the Together job finishes: download, convert, evaluate, report.
# Run from the lab root:  zsh step3_gui_eval/finish_pipeline.sh
set -euo pipefail
cd "$(dirname "$0")/.."
PY=.venv-vlm/bin/python

echo "[1/6] waiting for Together job to finish"
while true; do
  state=$($PY -I step3_gui_eval/train_together.py status 2>/dev/null | head -1 | $PY -I -c "import json,sys; print(json.loads(sys.stdin.read())['status'])")
  case "$state" in
    completed) break ;;
    error|failed|cancelled|user_error) echo "job ended with status=$state"; exit 1 ;;
  esac
  sleep 60
done

echo "[2/6] downloading merged checkpoint"
$PY -I step3_gui_eval/train_together.py download

echo "[3/6] unpacking"
rm -rf models/together_merged/hf && mkdir -p models/together_merged/hf
zstd -d -f models/together_merged/model.tar.zst -o models/together_merged/model.tar
tar -xf models/together_merged/model.tar -C models/together_merged/hf
merged_dir=$(dirname "$(find models/together_merged/hf -name config.json | head -1)")
echo "merged weights in $merged_dir"

echo "[4/6] filling processor/tokenizer files missing from the merged export with the base model's"
base_snapshot=$(ls -d ~/.cache/huggingface/hub/models--Qwen--Qwen3.5-4B/snapshots/*/ | head -1)
for f in preprocessor_config.json video_preprocessor_config.json chat_template.jinja chat_template.json tokenizer.json tokenizer_config.json generation_config.json; do
  if [ ! -e "$merged_dir/$f" ] && [ -e "$base_snapshot/$f" ]; then cp "$base_snapshot/$f" "$merged_dir/"; echo "  copied $f"; fi
done

echo "[5/6] converting to MLX 4-bit (same settings as the base model)"
rm -rf models/qwen35_4b_ft_4bit
$PY -m mlx_vlm.convert --hf-path "$merged_dir" --mlx-path models/qwen35_4b_ft_4bit -q --q-bits 4

echo "[6/6] evaluating tuned model and rendering report"
$PY step3_gui_eval/run_vision_eval.py --arm qwen35_ft --model models/qwen35_4b_ft_4bit --run-dir runs/gui_eval_v2
$PY step3_gui_eval/make_report.py runs/gui_eval_v2
echo "PIPELINE DONE"
