---
name: gui-model-lab
description: Repeats Sentra's GUI-agent model pipeline end to end. It captures screenshots and click labels from a running web app, builds held-out click-grounding eval and train sets, scores Claude (Haiku/Sonnet), a fuzzy floor, an oracle and local vision models (UI-Venus, Qwen-VL), fine-tunes UI-Venus on a rented RunPod GPU or Qwen on Together, grades and writes benchmark-style reports, benchmarks browser-agent capacity on the VPS, and turns it all into cost-per-run and pricing numbers. Use it whenever someone in this repo wants to train or tune a vision/GUI model, build a dataset from app screenshots, run or extend the click-grounding evals, compare a local model with Claude, rent a GPU for fine-tuning, benchmark agent concurrency or infra cost, or regenerate the eval/infra reports. That includes "do the same training for app X", "re-run the evals", "can the 2B beat Sonnet now", "how many agents fit on the box" or "update the cost model".
---

# GUI model lab

This is the pipeline built in the first Sentra research sessions. The code lives in `~/dev/personal/sentra-ml/` and every script finds its paths from its own location, so run commands from `~/dev/personal/sentra-ml/`:

```
~/dev/personal/sentra-ml/step3_gui_eval/   capture → eval sets → Claude/floor/oracle eval → MLX vision eval → Together fine-tune → PDF report
~/dev/personal/sentra-ml/step4_gui_venus/  UI-Venus ms-swift data → RunPod pod (vLLM eval + LoRA) → grading
~/dev/personal/sentra-ml/step5_infra/      VPS capacity benchmark → planner token eval → cost model → HTML report
data  runs  results  reports  models (under ~/dev/personal/sentra-ml/)   (data/models/logs are git-ignored)
```

The summary of what's already known is in the repo `README.md`. Read it before proposing work, so you build on the measured baseline instead of re-deriving it.

## Ground rules (each one cost us something the first time)

- **Keep the Mac cool.** The user reported a 93 °C CPU and was angry. Run heavy local compute only if they ask: MLX inference over many cases, capturing WebGL pages, training. Push it to RunPod or the VPS. If you do run local MLX, use `--cooldown 8`. Never claim "it's fine" without checking temperature or load.
- **Money needs a yes.** Before creating a pod, launching a fine-tune or buying anything, state the GPU, the $/h and a worst-case total, and wait for approval. Hard caps used so far: Together $10, RunPod ~$10. `runpod_ctl.py` refuses pods above `MAX_RATE_USD` and arms an on-pod watchdog that deletes the pod after `HARD_STOP_HOURS`. Keep both. Delete the pod as soon as results are downloaded, and confirm there are 0 pods afterwards.
- **The user handles payments, passwords and key creation.** Keys live in `.env` (git-ignored, chmod 600). Never print them. Check the size of `.env` before relying on it: the sentra copy has been seen empty, while the original still exists in `../ai-traning-lab/.env`. If it's empty, ask the user to fill in `TOGETHER_API_KEY`, `TOGETHER_PROJECT_ID` and `RUNPOD_API_KEY`.
- **The VPS is shared.** Read `~/.claude/vps.md` first. Check `pm2 list` and `free -m` before loading it. Keep the safety aborts in `bench.sh`, never `pkill` broadly there, and clean up `bench-*` containers afterwards.
- **Report honestly.** Label every number MEASURED, MEASURED-EARLIER, PRICE or ESTIMATE. Report null results as prominently as wins. Use the `experiment-engineer` skill for eval design and statistics.

## Stage 1: capture data from the app (`collect_cases.py`)

1. Start the app (the target app: `cd ~/dev/personal/example-shop && npm run dev`, port 5173). For a new app, edit `BASE_URL`, `EVAL_ROUTES` and `TRAIN_ROUTES` at the top of the script.
2. **Eval and train routes must be disjoint.** A model must never be tested on a screen it trained on. Five train routes are held back as validation (`VALIDATION_ROUTES` in `build_venus_data.py`).
3. Drop WebGL/canvas-heavy routes (globe, maps, radar). They overheat the Mac and have no DOM targets.
4. Run `.venv-vlm/bin/python -I step3_gui_eval/collect_cases.py --split eval`, then `--split train`. It freezes animations (CSS + `reduced_motion`), waits `COOLDOWN_MS` per page, takes Playwright `aria_snapshot(mode="ai")` refs, computes the "clickable owner" of each target, and has Sonnet write visual, human-style instructions from boxed screenshots.
5. Outputs: `data/gui_eval/` and `data/gui_train/`. Last time: 189 eval cases on 122 pages, 1,809 train cases on 213 pages.

**Grading model.** A click is correct if it lands inside the target's owner box. When boxes overlap, the smallest box containing the point wins. A ref is correct if it resolves to that owner. Groups: named, duplicate_name, unnamed, svg (charts/maps), negative. Negatives and non-SVG elements missing from the accessibility tree are excluded from the main score.

## Stage 2: baselines (`run_eval.py`)

```
.venv-vlm/bin/python -I step3_gui_eval/run_eval.py --arms oracle floor --run-dir runs/gui_eval_vN
.venv-vlm/bin/python -I step3_gui_eval/run_eval.py --arms haiku --run-dir runs/gui_eval_vN --workers 4
.venv-vlm/bin/python -I step3_gui_eval/run_eval.py --arms sonnet --run-dir runs/gui_eval_vN --workers 4
```

- Claude arms go through `claude -p --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence --output-format json`, so token counts, `total_cost_usd` and `duration_api_ms` are recorded.
- **Floor** is a difflib fuzzy match (0.6). **Oracle** proves the harness can score 100%. Smoke-test first with `--limit 5`.
- In zsh, pass each arm as a separate word (`--arms oracle floor`). Never name a variable `path`: it is tied to `PATH`.

## Stage 3: local vision model on the Mac (`run_vision_eval.py`), only if the user accepts the heat

- `--model <mlx dir> --arm <name> --run-dir runs/gui_eval_vN --resume --cooldown 8`.
- Qwen3-VL/3.5 answers `{"point_2d":[x,y]}` on a 0–1000 scale. Qwen3.5 is a thinking model, so the script sets `enable_thinking=False` (otherwise output gets truncated).
- To convert a model: `python -m mlx_vlm.convert --hf-path … -q --q-bits 4`.

## Stage 4: fine-tune

**Recommended: UI-Venus-1.5 on RunPod** (inclusionAI, Apache-2.0, Qwen3VL architecture). It answers `[x,y]` on a 0–1000 scale, `[-1,-1]` when the target isn't there.
1. `.venv-vlm/bin/python -I step4_gui_venus/build_venus_data.py` writes `data/venus_pod/`: train/valid in ms-swift jsonl with absolute `/workspace/data/...` image paths, plus `eval.jsonl`. It adds extra DOM targets and 5 crops/zooms per SVG target.
2. `.venv-vlm/bin/python -I step4_gui_venus/runpod_ctl.py all` (after approval). It creates an L40S secure-cloud pod (~$1.09/h, image `runpod/pytorch:1.0.2-cu1281-torch280-ubuntu2404`), uploads, runs `pod_job.sh` (vLLM zero-shot evals, then `swift sft` LoRA r16 α32 with the vision tower trainable, 2 epochs, lr 1e-4; merge; eval), downloads, and deletes the pod. Use `watch` or `resume` if the session dropped. The full 8B + 2B job cost ~$2.85.
3. `.venv-vlm/bin/python step4_gui_venus/grade_pod_results.py` writes `runs/gui_eval_v2/<arm>.jsonl`.

**Alternative: Qwen3.5-4B on Together** (`train_together.py launch|status|download`, then `finish_pipeline.sh`). The $4 minimum per job applies. `total_price` comes back in billionths of a dollar. `estimate_price` isn't available for image datasets, so the script computes a worst-case bound itself. It scored worse (61%) than untuned UI-Venus, so only pick it for a reason.

## Stage 5: report and comparison

- `.venv-vlm/bin/python step3_gui_eval/make_report.py` builds the landscape benchmark PDF. Add new arms in `ALL_ARMS` and give each a `hardware` field.
- Paired comparison of two arms on the same cases: `python3 .claude/skills/experiment-engineer/scripts/compare_runs.py A.txt B.txt --paired` (from the repo root; one 0/1 per case, same order). Report the delta, the 95% CI, and how many targets were fixed vs broken. Per-group deltas matter: charts behave differently from labels.

## Stage 6: infra capacity and costs (`~/dev/personal/sentra-ml/step5_infra/`, see its README)

- `bench.sh` runs on the VPS in the existing `qalab` setup (Playwright 1.49.1 image, `qalab-net`). It tests contexts, processes and containers at 1/5/10/13/20/30 agents, headed vs headless and stream vs video. Use `setsid nohup … < /dev/null &` so ssh returns. After `rsync`, `chmod +x` the script again.
- `planner_eval.py` replays recorded steps through Haiku/Sonnet for tokens and latency. Its synthetic tasks are too easy (both models scored 100%), so use the real-page profile for quality.
- `analyze.py` produces `infra_report/index.html`, `runs.csv` and `cost_model.json`. Prices and assumptions sit in the `PRICES` / `ASSUMPTIONS` blocks; refresh them with a web search, since they change.

## Baseline to beat (held-out 164 targets, v2)

| Arm | Overall | Charts | Speed |
|---|---|---|---|
| Sonnet 5.5 | 76.8% | 50% | ~4 s |
| Haiku 5.5 | 69.5% | — | ~4 s |
| UI-Venus 8B untuned / tuned | 71.3% / 71.3% | 38% / 32% | 0.27 s on L40S |
| UI-Venus 2B untuned / tuned | 67.1% / 67.7% | 23% / 23% | 0.08 s |
| Floor | 40.2% | — | — |

What we learned:
- Tuning on template and named-marker instructions didn't help, and hurt charts.
- The gap to Sonnet is charts/maps, so the next data should be chart screens with visual, position-based instructions plus "not on this page" negatives.
- Routing on instruction text fails because ~95% of instructions contain quotes. A perfect router would reach 86.6%, so routing needs a confidence signal: 2B/8B agreement, logprobs or a crop verifier.

## Pitfalls seen so far
- `evaluate_all` can't resolve `aria-ref`. Use `locator("aria-ref=…").evaluate(..., timeout=150)` inside try/except.
- Refs can carry frame prefixes (`f90e3`), and YAML lines may be quoted (`- 'link "X: Y" [ref=…]'`). The regex must allow both.
- ms-swift needs `datasets<4.8.5` and `huggingface_hub<2`, while vLLM needs `huggingface_hub>=2`. `pod_job.sh` switches between them per step. Ubuntu 24.04 also needs `PIP_BREAK_SYSTEM_PACKAGES=1` and `--model_type qwen3_vl`.
- `pkill -f pod_job.sh` kills your own ssh session. Use `'[p]od_job.sh'`.
- The RunPod REST base is `https://api.runpod.io/v2` (`rest.runpod.io` is gone). GPU listings come from `/v2/catalog/gpus`.
- Only count a results file once it has all rows; don't trust a partial file.
