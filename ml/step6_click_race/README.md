# Step 6: click-race spike (one browser, local model)

Step one of the click-race demo: one real Chromium on the live MilitarySpend app, clicking with a real mouse where a
local vision model says. No race, no grid yet.

| File | What |
|---|---|
| `locator.py` | `locate(screenshot_png, instruction) -> point or None`. `MlxLocator` (in-process MLX) and `OpenAIEndpointLocator` (any OpenAI-compatible `/v1/chat/completions` with image input, e.g. `vllm serve`). `CLICK_MODEL_URL` set = endpoint, else MLX. Prompt/parsing are imported from step 3/4, not rewritten. |
| `drive_one.py` | Runs eval cases on the live app: navigate → screenshot → locate → `page.mouse.click`, judges the hit, times each part. |
| `probe_endpoint.py` | Sends stored screenshots through the endpoint client at 1..N concurrent callers. |
| `race.py` | The live race runner: Sonnet (CLI, 1 browser) vs local UI-Venus 2B (N browsers, one shared queue). See [Race](#race). |
| `race_server.py` | Event bus + stdlib HTTP server for the race: SSE `/events`, `/shots/<file>`, `POST /start`. |

## Model

Tuned UI-Venus-1.5 2B (`models/venus2b_ft_merged`, bf16, not quantized). mlx_vlm 0.8.1 can't read its
transformers-5 config, so `models/venus2b_ft_mlx/` symlinks the weights and has a patched `config.json`:
`text_config.rope_theta` + `rope_scaling` taken from `rope_parameters`, `vision_config.model_type = "qwen3_vl"`.
No weight conversion. Check: on the stored `desktop_glossary_s2` screenshot MLX gives `[153,938]` with 1340 prompt
tokens, the same output and token count the vLLM pod run recorded.

Prompt: `build_venus_data.USER_PROMPT`. Parsing: `grade_pod_results.POINT` (`[-1,-1]` = no click). Temperature 0, max 24 tokens.

## Run

```
cd ~/dev/personal/militaryspend && npm run dev          # port 5173, separate shell
cd ~/dev/personal/sentra/ml
./.venv-vlm/bin/python step6_click_race/drive_one.py --cases 30      # writes runs/click_race_v1/
# GPU later: CLICK_MODEL_URL=http://<host>:8000/v1 [CLICK_MODEL_NAME=<served id>] ./.venv-vlm/bin/python step6_click_race/drive_one.py
```

Cases are a seed-7 random sample of 30 from the 164 non-negative eval cases (16 held-out routes; 22 desktop
1440×900, 8 mobile 390×844, device scale 1). Each page is opened like `collect_cases.py` does it:
`networkidle`, freeze-animations CSS, `reduced_motion`, 1 s settle, scroll to the captured step, 0.4 s settle.
Every route is loaded once before timing starts (cold Vite dev compiles take about 25 s). There is an 8 s cooldown between cases.

## How a hit is judged on the live page

1. The stored target (`targets.json`: tag, text, box) is matched to a live clickable owner (the same owner rule as
   `collect_cases.py`): same tag and text, nearest centre. If the text is empty or nothing matches, same tag with a
   size within 20% and a centre within 40 px. 30/30 matched (26 by text, 4 by geometry), all within 1 px of the stored box.
2. A capture-phase `click` listener resolves the real (`isTrusted`) click event's target to its owner. **HIT means it is
   the matched element.** So the browser's own hit-testing decides, including z-order and overlays.

Where the live page can differ from the stored screenshot: live data and clocks, lazy content, fonts and layout, and
hover state (the mouse moves before the click). Also, the stored grade uses the "smallest box containing the point"
rule and ignores z-order, while the live grade uses the topmost element. Measured here: the live screenshots changed
0–0.44% of pixels compared with the stored ones (threshold 24/255), and **the model gave the same point on the live
and the stored screenshot in 30/30 cases**.

## Results (MEASURED 2026-11-28, Apple M3 16 GB, headless Chromium, `runs/click_race_v1/`)

Seconds per step (warm model):

| Part | All 30: median / worst | Desktop (22) | Mobile (8) |
|---|---|---|---|
| Screenshot | 0.043 / 0.065 | 0.044 / 0.065 | 0.024 / 0.030 |
| Model call | 4.24 / 5.04 | 4.28 / 5.04 | 1.40 / 1.50 |
| Click | 0.010 / 0.059 | 0.009 / 0.059 | 0.012 / 0.044 |
| **Step total** | **4.30 / 5.12** | **4.35 / 5.12** | **1.44 / 1.53** |

Navigation and settle before each step (not part of the step): median 2.73 s, worst 3.18 s. Model load: 2.0 s.
Separate probe: a desktop call is ~1340 prompt tokens, prefilled at ~350 tok/s (≈3.8 s, mostly the image), then
~10 output tokens at ~26 tok/s (≈0.4 s).

Hits on the same 30 cases:

| Condition | Hits |
|---|---|
| **Live page, real click (MLX)** | **24/30 (80%)** |
| Live point graded on the stored boxes | 24/30 |
| Stored screenshot, MLX | 24/30 |
| Stored screenshot, vLLM on the L40S pod (`runs/gui_eval_v2/venus2b_ft.jsonl`) | 23/30 |

- Live vs pod, paired: +3.3 points, 95% CI [0, +10], so **no detectable difference** (`compare_runs.py --paired`).
  The one difference is `desktop_visualization_s2_t4`: MLX and vLLM give different points on the same image. That's a backend difference, not a live-page difference.
- By group (live): named 18/19, duplicate_name 4/4, svg 2/7. The misses are charts and maps, as in the full eval.
- This sample is easier than the full set: the pod scored 23/30 = 77% on it vs 111/164 = 67.7% overall. Don't quote 80% as the model's accuracy.

Memory (whole run): Python peak memory footprint **6.36 GB** (`/usr/bin/time -l`), max RSS 3.01 GB, MLX Metal peak
5.06 GB. Chromium (all child processes, one page) peaked at 637 MB RSS. The macOS thermal/performance warning level stayed unset.

### Shared server probe (MEASURED, `runs/click_race_v1/probe_endpoint_mlx_server.log`)

`OpenAIEndpointLocator` was run against `python -m mlx_vlm.server` (OpenAI-compatible, same model on this Mac,
8 stored desktop screenshots per level):

| Concurrent callers | Throughput | Latency median / worst | Hits (stored eval: 7/8) |
|---|---|---|---|
| 1 | 0.081 steps/s | 11.8 / 17.5 s | 7/8 |
| 2 | 0.096 steps/s | 20.4 / 27.7 s | 2/8 |
| 4 | 0.089 steps/s | 34.3 / 56.3 s | 3/8 |

The client works (1 caller gives the same hits as the stored eval). But mlx_vlm.server is ~2.8× slower than in-process
calls, its throughput doesn't grow with more callers, and **its answers go wrong when requests overlap**. The cause
wasn't investigated. The client is **untested against vLLM**.

## What this means for the race

- One browser at desktop size: 4.3 s per step locally vs ~4 s for Sonnet (MEASURED-EARLIER, `README.md`). The local
  model doesn't win on speed on this Mac. At mobile size it's 1.4 s.
- A grid on this Mac can't beat one hosted browser. The model call is GPU prefill-bound and calls run one after another, so the whole grid gets
  ≈1/4.3 = 0.23 desktop steps/s (ESTIMATE from the measured serial time; batching gave no gain in the probe above).
  With N browsers each one waits ≈N × 4.3 s per step. Memory isn't the limit: model 5–6 GB, plus about 0.6 GB per Chromium
  (ESTIMATE, one browser measured) fits several browsers in 16 GB. Heat during long runs is untested.
- The race needs a GPU endpoint: vLLM on an L40S measured 0.08 s per 2B call (MEASURED-EARLIER, batch 1, no HTTP or
  image upload). Serial, that's ~12 steps/s, so a 10-browser grid would run ~1 s per browser step (ESTIMATE). vLLM batching under concurrency is untested.
- Speed levers not tried here: 4-bit weights, a smaller image (`max_pixels`), mobile viewport for the grid. Each one
  changes accuracy and would need re-running the stored eval.

## Race

`race.py` runs the live click race. Both sides work through the same case list (`drive_one.pick_cases`, the same
seed-sampled non-negative eval cases) on the same running app, and each side does each case once.

- **`sonnet`**: one browser, cases in order. Per case: live `page.aria_snapshot(mode="ai")` → `claude -p --model sonnet`
  with the exact `run_eval.run_claude` command, system prompt, prompt layout and `ANSWER_PATTERN` parsing →
  `locator("aria-ref=<ref>").bounding_box()` → real `page.mouse.click` at the box centre (no scrolling). `NOT_FOUND`,
  unparseable output or a ref with no box means no click (`click: null`, a miss).
- **`local`**: N browsers pull from one `asyncio.Queue`. Per case: screenshot → `locator.locate()` → real mouse click.
  In-process MLX runs on one dedicated model thread behind a lock, so calls never overlap (the model is also loaded on
  that thread). With `CLICK_MODEL_URL` set, up to `--max-concurrent-model` HTTP calls run at once.
- Each browser is its own headless Chromium process. Page preparation (viewport, `networkidle`, frozen animations,
  1 s + 0.4 s settle, scroll) and hit judging are `drive_one.py`'s: `MARK_TARGET_JS` marks the stored target's live
  owner, `CLICK_LISTENER_JS` resolves the trusted click to its owner. HIT = same element.
- Before `POST /start`, the process loads and warms the model on a stored screenshot, opens every browser and loads
  every route once in each (cold Vite compiles). None of that is on the race clock.

### Run

```
cd ~/dev/personal/militaryspend && npm run dev                      # port 5173, separate shell
cd ~/dev/personal/sentra/ml
./.venv-vlm/bin/python step6_click_race/race.py --cases 6 --local-browsers 2     # wait for "READY"
curl -X POST http://localhost:5185/start                            # the race begins
# after "race finished" it keeps serving /events and /shots for late clients; Ctrl-C to stop
cd ~/dev/personal/sentra/apps/main-fe && VITE_RACE_EVENTS_URL=http://localhost:5185/events npm run dev
```

The front end only reads `/events`; starting the race is the `curl` (or any `POST /start`). A client that connects
at any time first gets every event so far, then live ones. Local side on a GPU endpoint instead of MLX:
`CLICK_MODEL_URL=http://<host>:8000/v1 [CLICK_MODEL_NAME=<id>] ... race.py --max-concurrent-model 8`.

| Flag | Default | What |
|---|---|---|
| `--cases` | 30 | cases in the race (seeded sample, sorted by case id) |
| `--seed` | 7 | sample seed |
| `--local-browsers` | 2 | browsers on the local side |
| `--port` | 5185 | events / shots / start server (127.0.0.1) |
| `--out` | `click_race_live_<timestamp>` | output folder under `ml/runs/`; refuses one that already has `events.jsonl` |
| `--local-usd-per-hour` | 0 | local `costUsd` = model seconds × rate ÷ 3600 |
| `--no-sonnet` | off | skip the Sonnet side (no Claude spend); `race_started` then lists only `local` |
| `--max-concurrent-model` | 4 | concurrent endpoint calls with `CLICK_MODEL_URL` (MLX is always 1) |
| `--model`, `--format` | `models/venus2b_ft_mlx`, `venus` | as in `drive_one.py` |
| `--sonnet-model`, `--sonnet-label`, `--local-label` | `sonnet`, … | CLI model and the labels shown in `race_started` |
| `--headed` | off | visible browsers |

### Output (`ml/runs/<out>/`)

- `events.jsonl`: exactly the events sent over SSE, one `RaceEventSchema` event per line.
- `steps.jsonl`: per click attempt, everything measured (navigation, screenshot, snapshot, model/CLI, queue wait,
  click, raw answer, target match, CLI API time and tokens, errors). `summary.json`: per-side totals and medians.
- `shots/`: JPEG (quality 70) of the page just before the click, full viewport size, 10–80 KB each.

Event fields: `at` = ms since `race_started`, taken when the click has been judged. `modelMs`: local = time inside
the model call (lock/queue wait excluded, it is in `steps.jsonl` as `model_queue_wait_s`); sonnet = wall time of the
`claude -p` process (includes CLI start-up). `costUsd`: sonnet = the CLI's `total_cost_usd` for that call. The Sonnet
side's screenshot is taken before the snapshot and is not part of its step time; the local side's screenshot is the
model input.

### Measured (MEASURED 2026-11-28, Apple M3 16 GB, headless, `runs/click_race_live_v1/`)

6 cases (2 desktop, 4 mobile), 2 local browsers, Sonnet on, MLX in-process. Race finished at 38.4 s.

| Side | Clicks | Hits | Done at | Cost (reported) |
|---|---|---|---|---|
| sonnet (1 browser) | 6 | 4 | 37.8 s | $0.264 (CLI `total_cost_usd`, 6 calls) |
| local (2 browsers) | 6 | 4 | 38.4 s | $0 (`--local-usd-per-hour 0`) |

Both sides hit the same 4 named targets and missed the same 2 chart/map (svg) targets. n = 6: no accuracy or speed
claim can be made from this; it only shows the runner works end to end.

Seconds per step, median (min–max):

| Part | sonnet | local |
|---|---|---|
| Navigation + settle (not in step) | 2.43 (2.33–3.14) | 2.65 (2.40–2.94) |
| Snapshot / screenshot | snapshot 0.060 (0.044–0.072) | screenshot 0.036 (0.020–0.179) |
| CLI call / model call | 2.91 (2.49–6.67); CLI-reported API time 1.05–4.58 s | 3.31 (3.18–11.49) |
| Wait for the model lock | — | 0.55 (0–11.44) |
| Click (ref lookup + mouse) | 0.024 (0.009–0.156) | 0.083 (0.077–0.136) |
| **Step** | **2.99 (2.55–6.81)** | **7.61 (3.64–22.33)** |

- Sonnet: the CLI process adds 1.45–2.16 s per call over the CLI-reported API time. Snapshot input was 6.8k–15.4k tokens.
- Local model calls were **~2.5× slower than the spike** (desktop 10.6/11.5 s vs 4.3 s, mobile 3.2–3.3 s vs 1.4 s).
  Not the race harness: the bare model alone in a fresh process, no browser, gave 9.3–12.0 s per desktop call the
  same hour. The Mac was loaded then (6.4 of 7 GB swap in use, load average ~5, other apps on the GPU). So
  machine state moves the local numbers a lot; check `vm.swapusage` and close heavy apps before a demo run.
- Event checks: all 14 lines of `events.jsonl` pass `RaceEventSchema` (`runs/click_race_live_v1/check_events.mts`,
  run with `node`; it rejects a line with `modelMs` renamed). An SSE client connected before `/start` and one
  connected mid-race and after the finish each got the full stream, identical to `events.jsonl`. A screenshot URL
  from an event returned `200 image/jpeg`.

Not tested: the `CLICK_MODEL_URL` path inside the race (never run against vLLM; `mlx_vlm.server` broke under
overlapping requests, see above), races longer than 6 cases or with more than 2 local browsers, heat over a long
race, the front end connected to a live run.
