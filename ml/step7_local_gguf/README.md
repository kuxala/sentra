# P1-A — Local GGUF runtime, downloads and latency (UI-Venus-1.5-2B)

Slice A of `docs/sentra-local-model/p1.md`. Runtime + latency only. **No accuracy
numbers here** — grading is slice P1-B (`grade.py`, `pins.md`). Raw per-case outputs
are in `ml/models/local-gguf/results/<arm>.jsonl` (git-ignored), 189 lines per arm
(164 scored cases + 25 `negative` rows kept in the raw output for P1-B).

## Machine

Apple M3, 16 GB RAM, macOS 26.6.2 (arm64), Metal. ~112 GB free disk at run time.
Linux x64 / macOS x64 / Windows x64 latency: **unmeasured** (no machines available);
their server builds are downloaded and pinned below.

## Runtime pin

llama.cpp release **b12843** (published 2026-11-28, latest release at run time).
Binary self-report: `version: 1.1.0-dev (build 12843, commit 918fe468d)`, AppleClang,
Darwin arm64. Qwen3-VL vision supported (`LLM_ARCH_QWEN3VL` in `src/llama-arch.cpp`,
`conversion/qwen3vl.py` in the same tag's converter). License: MIT (llama.cpp).

### Server archives (all four platforms, SHA-256 computed locally)

| Platform | URL | Bytes | SHA-256 | Executable in archive |
|---|---|---|---|---|
| macOS arm64 (Metal) | https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-macos-arm64.tar.gz | 16960908 | `4804463fe30a0800df83cca3d96f0d5227ef1be6319a7544b70220bfc15c48e4` | `llama-b12843/llama-server` |
| macOS x64 (CPU) | https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-macos-x64.tar.gz | 12693012 | `673affdd509fadf07b73533cf56de24f6ddbc0617b09623ca48616090612a64b` | `llama-b12843/llama-server` |
| Linux x64 (CPU) | https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-ubuntu-x64.tar.gz | 23590717 | `742c6c06c363a6f58812d3bef9862a98d3c204ee167cc22edfaa9b1b9e9d386f` | `llama-b12843/llama-server` |
| Windows x64 (CPU) | https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-win-cpu-x64.zip | 25413702 | `53cc9a5e7a796398a86b0665ff07a360735ad070ee13e4fdd69f68950ff1b44c` | `llama-server.exe` (flat zip) |

Sizes match the GitHub release API asset sizes. Only the macOS arm64 build was executed.

## Model artifacts

Third-party repo `noctrex/UI-Venus-1.5-2B-GGUF` exists (HF revision
`42af01579dbcd9a2269b29db6e478e455d711509`) with both required quantizations.
All three SHA-256s below were computed locally and **match the Hugging Face LFS
OIDs exactly**. License: apache-2.0 (base model `inclusionAI/UI-Venus-1.5-2B`);
the noctrex repo card declares no separate license.

| Purpose | URL | Bytes | SHA-256 |
|---|---|---|---|
| text Q4_K_M (arm `q4_k_m`) | https://huggingface.co/noctrex/UI-Venus-1.5-2B-GGUF/resolve/main/UI-Venus-1.5-2B-Q4_K_M.gguf | 1282440608 | `2e20249b0d13a69737350471a366c369a608958f8600441ff44dd223e716cf29` |
| text Q8_0 (arm `q8_0`) | https://huggingface.co/noctrex/UI-Venus-1.5-2B-GGUF/resolve/main/UI-Venus-1.5-2B-Q8_0.gguf | 2165040352 | `c50482bb36c6eda92e40451d81d162bc384b0e66a10b809f0c8c75d1424dc5f7` |
| mmproj F16 (all arms) | https://huggingface.co/noctrex/UI-Venus-1.5-2B-GGUF/resolve/main/mmproj-F16.gguf | 819394976 | `df84ad7622d75067c534bada9d84df826f8596069ab69e7ce96e9e41c96a2ecd` |

Official weights (arm 3 source), downloaded from
`https://huggingface.co/inclusionAI/UI-Venus-1.5-2B/resolve/main/model.safetensors`:
4877469712 bytes, SHA-256 `ca2e059e729b1d6dcb29040d817f36ddf09b4c6b7bf8c95b6c0929f069f64bea`
(matches HF LFS OID). Config/tokenizer files from the same repo revision.

### Own conversion (arm `own_q4_k_m`) — files stay local, never uploaded

Converted with `convert_hf_to_gguf.py` from the **same b12843 tag**
(`src/llama.cpp-b12843.tar.gz`), pinned deps from that tag's
`requirements/requirements-convert_hf_to_gguf.txt` (torch 2.11.0, transformers
4.57.6, numpy 2.2.x, sentencepiece) in a uv venv on Python 3.11.12.

Conversion and quantization both succeeded (no errors). Local artifacts:

| File (under `ml/models/local-gguf/converted/`) | Bytes | SHA-256 |
|---|---|---|
| `UI-Venus-1.5-2B-own-F16.gguf` (text, intermediate) | 4069680320 | `76aec9214d4a21df3c397cd5aa70829ba8cf81c108ceb687da42120ca31c0473` |
| `mmproj-own-F16.gguf` (projector, used by arm 3) | 819394784 | `deda310e06eb381163d9709adfd796ba74ed5bff71fae680f8bfa0514df0f018` |
| `UI-Venus-1.5-2B-own-Q4_K_M.gguf` (text, used by arm 3) | 1282440384 | `321b315ef3a25ff638ac3b01f18f1a127e228ba5ecb2fd1062903d99b8d7c18a` |

Quantizer report: `quant size = 1217.35 MiB (5.0262 BPW)`, quantize time 23.2 s.
Sizes are within 32–224 bytes of the noctrex equivalents (F16 4069680352, mmproj
819394976, Q4_K_M 1282440608) — metadata-level differences only. The point-agreement
provenance check (≥95% within 20/1000) is P1-B's job; raw outputs for both arms are
ready in `results/`.

In `run-meta.json`, arm `own_q4_k_m` file entries carry the **official source URL**
(`model.safetensors`) in `url` because the GGUF artifacts are local-only and were
never uploaded; `path`/`bytes`/`sha256` describe the actual converted files.

## Commands (exact)

All downloads/artifacts under `/Users/user/dev/personal/sentra/ml/models/local-gguf/`
(git-ignored). Eval data read from `/Users/user/dev/personal/sentra/ml/data/gui_eval/`.

```bash
# server archives + source (b12843)
curl -sSL -o llama-b12843-bin-<platform>.<ext> \
  https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-<platform>.<ext>
tar -xzf llama-b12843-bin-macos-arm64.tar.gz -C macos-arm64

# third-party GGUFs
curl -sSL -o <file>.gguf https://huggingface.co/noctrex/UI-Venus-1.5-2B-GGUF/resolve/main/<file>.gguf

# official weights
curl -sSL -o model.safetensors https://huggingface.co/inclusionAI/UI-Venus-1.5-2B/resolve/main/model.safetensors

# conversion env + own conversion (arm 3)
uv venv --python /opt/homebrew/bin/python3.11 .venv-convert
uv pip install --python .venv-convert/bin/python -r src/llama.cpp-b12843/requirements/requirements-convert_hf_to_gguf.txt
.venv-convert/bin/python src/llama.cpp-b12843/convert_hf_to_gguf.py official \
  --outfile converted/UI-Venus-1.5-2B-own-F16.gguf --outtype f16
.venv-convert/bin/python src/llama.cpp-b12843/convert_hf_to_gguf.py official --mmproj \
  --outfile converted/mmproj-own-F16.gguf --outtype f16
./server/macos-arm64/llama-b12843/llama-quantize \
  converted/UI-Venus-1.5-2B-own-F16.gguf converted/UI-Venus-1.5-2B-own-Q4_K_M.gguf Q4_K_M

# eval, one arm at a time (from the worktree)
python3 ml/step7_local_gguf/run_local_eval.py --arm <q4_k_m|q8_0|own_q4_k_m> --build b12843 \
  --server-bin .../server/macos-arm64/llama-b12843/llama-server \
  --model <text gguf> --mmproj <mmproj gguf> --model-url <url> --mmproj-url <url>
```

## Method

- `run_local_eval.py` (stdlib only) spawns `llama-server -m <text> --mmproj <proj>
  --host 127.0.0.1 --port <free> -c 4096 -ngl 99 -np 1 --jinja`, waits for `/health`,
  then sends all 189 cases **one at a time** to `/v1/chat/completions`: screenshot as
  base64 PNG data-URI at original resolution + the exact Decision-5 prompt (verbatim
  `USER_PROMPT` from `step4_gui_venus/build_venus_data.py`, instruction `rstrip(".")`),
  `temperature 0`, `max_tokens 24`. Server stopped in `finally` (SIGTERM→SIGKILL).
- Model output is untrusted text: only the first `[x,y]` regex is applied (same
  pattern as `grade_pod_results.py`); nothing else is executed. `[-1,-1]`/unparseable
  → `point: null`.
- **Cold** = first request after the server is healthy. Model load happens *before*
  `/health` returns 200, so load time is recorded separately as startup (spawn→health)
  in `run-meta.json` notes, not inside `cold_ms`.
- Warm median / p95 over the remaining 188 calls (p95 = linear interpolation).
- Peak RSS: `ps -o rss= -p <pid>` sampled every 0.5 s while the arm runs; max, in MB.
- Screenshots are the eval originals: 130 cases at 1440×900 (desktop), 59 at 390×844
  (mobile) — the same images the published `venus2b_zs` baseline used. (p1.md says
  "1280×800"; the actual eval set is these two sizes. No resizing was applied, matching
  `pod_eval.py`, whose 1.64 MP cap never triggered on these images.)

## Latency and RAM (measured, macOS arm64 Metal, b12843)

| Arm | Cases | Errors | Cold (ms) | Warm median (ms) | Warm p95 (ms) | Peak RSS (MB) | Server load spawn→health (s) |
|---|---|---|---|---|---|---|---|
| `q4_k_m` (noctrex Q4_K_M + mmproj F16) | 189 | 0 | 2061 | 562 | 5516 | 3559.6 | 12.1 |
| `q8_0` (noctrex Q8_0 + mmproj F16) | 189 | 0 | 1316 | 611 | 6090 | 4202.3 | 2.5 |
| `own_q4_k_m` (own Q4_K_M + own mmproj F16) | 189 | 0 | 1511 | 468 | 5906 | 3641.9 | 2.0 |

All three warm medians are far under the 5 s go/no-go budget (Decision in p1.md);
the accuracy half of the gate is P1-B's. The p95 tail (~5.5–6.1 s) is dominated by
the 1440×900 desktop screenshots (more vision tokens); mobile cases run ~300–600 ms.
The 12.1 s first-ever load includes cold disk reads of the just-downloaded GGUF;
subsequent arms loaded from warm OS cache (2.0–2.5 s). Peak RSS includes Metal
buffers, KV cache and image-embedding working memory, not just file sizes.

## Outputs

- `results/q4_k_m.jsonl`, `results/q8_0.jsonl`, `results/own_q4_k_m.jsonl` — 189 lines
  each: `case_id, arm, group, raw_output, point (0–1000 or null), point_px (or null),
  wall_ms, cold`.
- `results/run-meta.json` — machine, build, per-arm files (path/URL/bytes/SHA-256),
  cold/warm/p95/peak-RSS, plus a `servers` array with the four platform archives
  (added key: the prescribed shape had no slot for server artifacts, but the slice
  acceptance requires them in this file).
- `results/<arm>.server.log` — llama-server stdout/stderr per arm.

## Failures / deviations

Nothing failed: all downloads verified against GitHub/HF sizes and SHA-256, the
b12843 conversion succeeded for text and mmproj, and all 567 requests (3 × 189)
returned without error.

Deviations from the slice doc, with reasons:

1. **`run-meta.json` has an extra top-level `servers` array** (four platform
   archives, same file-entry fields + `platform`/`executable_in_archive`). The
   prescribed shape has no slot for server artifacts, but the acceptance criteria
   require them in this file. All prescribed keys/shapes are unchanged.
2. **Result rows carry an extra `group` field** so P1-B can split the 25 negative
   rows without re-joining `cases.jsonl`. All required fields are present.
3. **Screenshot sizes**: p1.md says "1280×800"; the actual eval set is 1440×900
   (130 cases) and 390×844 (59 cases). Sent at original resolution, exactly as
   `pod_eval.py` did for the published baseline — no resizing.
4. **Cold definition**: model load completes before `/health` returns 200, so
   `cold_ms` (first request after health) cannot include load time. Load is
   recorded separately per arm in `run-meta.json` notes (spawn→health seconds).
5. **Arm 3 `url` fields** point at the official source safetensors, not at the
   local GGUFs (which have no URL — they stay local, agents never upload).
6. Linux x64 / macOS x64 / Windows x64 latency unmeasured (no machines available),
   as p1.md allows; their builds are pinned.
