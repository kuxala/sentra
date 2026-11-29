# P1-B — Graded results, provenance and pins (local GGUF)

Slice B of `docs/sentra-local-model/p1.md`. Grading + provenance + go/no-go + the pins
table P3 copies. Runtime/latency method and downloads: P1-A (`README.md` in this folder).

- Graded: 2026-11-29, Apple M3, 16 GB, macOS 26.6.2 (darwin-arm64, Metal), llama.cpp **b12843**.
- Inputs: `ml/models/local-gguf/results/{q4_k_m,q8_0,own_q4_k_m}.jsonl` (189 lines each,
  0 request errors) + `run-meta.json` / `servers.json`; eval data
  `ml/data/gui_eval/cases.jsonl` (189 cases = 164 non-negative + 25 negative).
- Grader: `python3 ml/step7_local_gguf/grade.py` (same hit rule as the published
  `grade_pod_results.py`: first `[x,y]` on 0–1000, `[-1,-1]`/no point = miss,
  smallest containing box must equal the case's `target_index`).
- Every SHA-256 below was **recomputed locally** from the downloaded/converted file and
  matched `run-meta.json` / `servers.json` (10/10 files OK). No pin is invented.

## Results (164 non-negative cases; negative row over the 25 negatives)

| arm | overall | named | svg | duplicate | unnamed | negative |
|---|---|---|---|---|---|---|
| q4_k_m | 110/164 (67.1%) | 61/68 (89.7%) | 14/60 (23.3%) | 29/30 (96.7%) | 6/6 (100.0%) | 17/25 (68.0%) |
| q8_0 | 111/164 (67.7%) | 61/68 (89.7%) | 15/60 (25.0%) | 29/30 (96.7%) | 6/6 (100.0%) | 20/25 (80.0%) |
| own_q4_k_m | 111/164 (67.7%) | 62/68 (91.2%) | 14/60 (23.3%) | 29/30 (96.7%) | 6/6 (100.0%) | 17/25 (68.0%) |
| venus2b_zs (published) | 110/164 (67.1%) | 61/68 (89.7%) | 14/60 (23.3%) | 29/30 (96.7%) | 6/6 (100.0%) | — |
| Sonnet (published) | 144/189 (76.2%)† | 90%* | 50%* | — | — | — |

† Sonnet overall is over all 189 cases incl. negatives (published denominator); arm
overall is the non-negative subset. * README §1 rounded percentages; exact per-group
counts not published. venus2b_zs negative not published. Negative-case correctness =
the model refused (`[-1,-1]` / no valid point); a stray point hitting nothing is a miss.

Harness reproduction check: grading the **published** `venus2b_zs.raw.jsonl` (164
non-negative cases) with this same `grade.py` reproduces 110/164, 61/68, 14/60, 29/30,
6/6 exactly. The local `q4_k_m` arm matches those aggregates with only 2 per-case
correctness flips vs the published vLLM run (`desktop_visualization_s2_t5`,
`desktop_visualization_s2_t10`), which cancel out.

### Latency and RAM (macOS arm64 Metal, b12843; from run-meta.json)

| arm | cold | warm median | warm p95 | peak RAM | server load spawn→health |
|---|---|---|---|---|---|
| q4_k_m | 2.06 s | 0.56 s | 5.52 s | 3560 MB | 12.1 s (cold disk) |
| q8_0 | 1.32 s | 0.61 s | 6.09 s | 4202 MB | 2.5 s |
| own_q4_k_m | 1.51 s | 0.47 s | 5.91 s | 3642 MB | 2.0 s |

Cold = first request after `/health`; model load completes before health, so load time
is the separate startup column (P1-A method). Warm p95 tail (~5.5–6.1 s) is the
1440×900 desktop screenshots; still inside Decision 9's 20 s warm budget.
**darwin-x64, linux-x64, win32-x64 latency: unmeasured** (no machines available);
their server builds are pinned below.

## Provenance — REJECTED (third-party not accepted)

q4_k_m (noctrex) vs own_q4_k_m (our conversion), agreement = both null or both
non-null within ±20 per axis on the 0–1000 scale:

**154/189 (81.5%) < 95% threshold → third-party REJECTED.**
Mismatches: 9 null-vs-point (one side refused, the other predicted), 26 distance > 20
(max 425 units). Both artifact sets hash-verified against their sources, so this is
behavioral divergence, not corruption — file sizes differ by only 224 B (text) and
192 B (mmproj), yet predictions diverge on 35/189 cases.

Per Decision 4: **pin our own conversion; user must upload to Hugging Face** (agents
never upload). Note the aggregates are nearly identical (110 vs 111 overall, 61 vs 62
named) — the rejection follows the locked point-agreement rule, not an accuracy fail.

## Go/no-go — GO

Rule: warm median ≤ 5 s on darwin-arm64 AND named-label accuracy ≥ 84.7%.
Note: p1.md says "87% baseline", but the verified untuned-2B named figure is
61/68 = 89.7% (87% is the 8B row in README §1), so the gate uses 89.7% − 5 pts = 84.7%.

- q4_k_m: PASS (warm 0.56 s; named 89.7%)
- q8_0: PASS (warm 0.61 s; named 89.7%)
- own_q4_k_m: PASS (warm 0.47 s; named 91.2%)

**VERDICT: GO — healing on by default. Chosen quantization: Q4_K_M; source: our own
conversion (user must upload to Hugging Face).**

Q8_0 also passes but is not needed (Decision 4: Q4_K_M default unless P1 shows Q8_0
required): +0.6 pt overall for +883 MB download and +642 MB peak RAM.

## Pins (P3 copies this table)

### llama-server b12843, per platform (MIT)

| Purpose | Platform | URL | Bytes | SHA-256 | Notes |
|---|---|---|---|---|---|
| llama-server | darwin-arm64 | https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-macos-arm64.tar.gz | 16960908 | `4804463fe30a0800df83cca3d96f0d5227ef1be6319a7544b70220bfc15c48e4` | Metal; exe `llama-b12843/llama-server`; MIT |
| llama-server | darwin-x64 | https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-macos-x64.tar.gz | 12693012 | `673affdd509fadf07b73533cf56de24f6ddbc0617b09623ca48616090612a64b` | CPU; exe `llama-b12843/llama-server`; MIT; latency unmeasured |
| llama-server | linux-x64 | https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-ubuntu-x64.tar.gz | 23590717 | `742c6c06c363a6f58812d3bef9862a98d3c204ee167cc22edfaa9b1b9e9d386f` | CPU; exe `llama-b12843/llama-server`; MIT; latency unmeasured |
| llama-server | win32-x64 | https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-win-cpu-x64.zip | 25413702 | `53cc9a5e7a796398a86b0665ff07a360735ad070ee13e4fdd69f68950ff1b44c` | CPU; exe `llama-server.exe` (flat zip); MIT; latency unmeasured |

### Chosen weights — OUR conversion (apache-2.0, base `inclusionAI/UI-Venus-1.5-2B`)

Converted with `convert_hf_to_gguf.py` + `llama-quantize` from llama.cpp **b12843**
(P1-A README has exact commands). Local files under `ml/models/local-gguf/converted/`.

| Purpose | URL | Bytes | SHA-256 | License / notes |
|---|---|---|---|---|
| text GGUF Q4_K_M | **not published — user must upload to Hugging Face** (local: `converted/UI-Venus-1.5-2B-own-Q4_K_M.gguf`) | 1282440384 | `321b315ef3a25ff638ac3b01f18f1a127e228ba5ecb2fd1062903d99b8d7c18a` | apache-2.0 (UI-Venus weights); P3 must not ship until the user publishes and the URL is pinned here |
| mmproj F16 | **not published — user must upload to Hugging Face** (local: `converted/mmproj-own-F16.gguf`) | 819394784 | `deda310e06eb381163d9709adfd796ba74ed5bff71fae680f8bfa0514df0f018` | apache-2.0 (UI-Venus weights); same upload requirement |

Conversion source (input pin, verified locally):

| Purpose | URL | Bytes | SHA-256 | License |
|---|---|---|---|---|
| official weights (safetensors) | https://huggingface.co/inclusionAI/UI-Venus-1.5-2B/resolve/main/model.safetensors | 4877469712 | `ca2e059e729b1d6dcb29040d817f36ddf09b4c6b7bf8c95b6c0929f069f64bea` | apache-2.0 |

### Rejected third-party artifacts (audit record — DO NOT SHIP)

Hash-verified downloads from `noctrex/UI-Venus-1.5-2B-GGUF` (HF revision
`42af01579dbcd9a2269b29db6e478e455d711509`; repo card declares no separate license,
base model apache-2.0). Rejected by the 81.5% provenance agreement above.

| Purpose | URL | Bytes | SHA-256 |
|---|---|---|---|
| text Q4_K_M (arm q4_k_m) | https://huggingface.co/noctrex/UI-Venus-1.5-2B-GGUF/resolve/main/UI-Venus-1.5-2B-Q4_K_M.gguf | 1282440608 | `2e20249b0d13a69737350471a366c369a608958f8600441ff44dd223e716cf29` |
| text Q8_0 (arm q8_0) | https://huggingface.co/noctrex/UI-Venus-1.5-2B-GGUF/resolve/main/UI-Venus-1.5-2B-Q8_0.gguf | 2165040352 | `c50482bb36c6eda92e40451d81d162bc384b0e66a10b809f0c8c75d1424dc5f7` |
| mmproj F16 (noctrex) | https://huggingface.co/noctrex/UI-Venus-1.5-2B-GGUF/resolve/main/mmproj-F16.gguf | 819394976 | `df84ad7622d75067c534bada9d84df826f8596069ab69e7ce96e9e41c96a2ecd` |

## Reproduce

```bash
# grade all arms (defaults read the main checkout's git-ignored results + eval data)
python3 ml/step7_local_gguf/grade.py
# override: --results DIR --eval-dir DIR
```

Verification done this pass: SHA-256 recomputed for all 4 server archives, all 3
noctrex files, both own-conversion files and the official safetensors — 10/10 match
run-meta/servers.json. Published-baseline reproduction and the 2-flip comparison above
used the published raw outputs read-only.

## Limits

- One deterministic run per arm (temperature 0); no seed variance estimated.
- Latency/RAM measured on darwin-arm64 only; other platforms unmeasured.
- Provenance tolerance is per-axis ±20/1000; "within 20 units" read as Chebyshev distance.
- The own-conversion GGUF/mmproj have no download URL until the user uploads them;
  P3's manifest cannot be finalized before that (open item in index.md).
