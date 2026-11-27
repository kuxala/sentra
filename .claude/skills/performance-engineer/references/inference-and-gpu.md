# GPU, training throughput and model inference

Framework flags and kernel-level options change quickly. Use this file for *what to measure and in which order*; confirm exact flags and APIs in the current documentation of the framework or serving stack before recommending them.

## Is the GPU even the bottleneck?
- Watch utilisation and memory while the workload runs: `nvidia-smi --query-gpu=utilization.gpu,utilization.memory,memory.used,memory.total,power.draw --format=csv -l 1`, or `nvidia-smi dmon`. On Apple Silicon: `sudo powermetrics --samplers gpu_power -i 1000`, or Activity Monitor's GPU history.
- **Low GPU utilisation with high latency or low throughput** means the GPU is waiting for something: data loading, CPU pre/post-processing, tokenisation, Python overhead between small ops, host-to-device copies, batch size 1, a single-threaded request loop, or I/O. More or bigger GPUs will not help; they will sit equally idle.
- **High GPU utilisation** means the model computation dominates: now batching, precision, compilation, model size and hardware are the levers.
- Utilisation is a coarse signal (percentage of time any kernel was running). Confirm with a breakdown before acting.

## Timing GPU code correctly
- GPU calls are asynchronous: synchronise before reading the clock (PyTorch: `torch.cuda.synchronize()`), or timings attribute work to the wrong line.
- Discard warm-up iterations (allocation, autotuning, compilation, caches).
- Fix input shapes or bucket them; variable shapes change the result.
- Profile with the framework's profiler (PyTorch: `torch.profiler` with CPU and CUDA activities) to split time between data loading, host code, device kernels and memory copies.

## Segment an inference request
Queue wait -> pre-processing/tokenisation -> host-to-device copy -> model forward (for generation: prefill, then per-token decode) -> post-processing -> serialisation -> network. Time each. The user's "the model is slow" is often two of the non-model segments.

## Metrics
| Workload | Report |
|---|---|
| Classification / embedding | p50/p95/p99 latency at a stated RPS and batch size; throughput (items/s); GPU memory |
| LLM generation | time to first token, output tokens/s per request, total tokens/s across concurrent requests, p95 end-to-end at a stated concurrency, input and output lengths used |
| Training | samples/s or tokens/s, data-loader wait fraction, GPU utilisation, time per epoch, cost per run |

Latency and throughput trade off through batch size and concurrency: always state both and the operating point. Tokens/s from a different machine, quantisation, context length or batch size is an Estimate for this user, not a measurement.

## Levers, cheapest first (re-measure after each)
1. **Stop idle time**: move pre/post-processing off the request path or parallelise it; raise data-loader workers and use pinned memory for training; remove per-request model or tokenizer loading; reuse connections.
2. **Batching**: batch requests (dynamic batching in the serving layer) until latency at the target percentile is hit. Often the largest single gain when utilisation is low.
3. **Concurrency model**: one Python process handling requests serially leaves the GPU idle; use the serving stack's worker and batching settings before changing stacks.
4. **Precision and memory format**: mixed or half precision, quantisation. Changes outputs - measure quality on an eval set, not just speed.
5. **Compilation and runtime**: graph compilation or an optimised inference runtime. Gains vary by model; measure on your shapes.
6. **Model changes**: smaller or distilled model, shorter prompts, capped output length, caching of repeated prefixes or results. Check quality impact.
7. **Hardware and topology**: bigger GPU, more replicas, a dedicated inference server, autoscaling. Justified only after the GPU is shown to be saturated at an acceptable batch size.

## Memory
- Out-of-memory with headroom on paper: fragmentation, cached allocator blocks, activations at peak batch size or sequence length, several model copies across workers.
- Rough weight-memory estimate: `parameters x bytes per parameter` (4 for fp32, 2 for fp16, about 0.5-0.6 for 4-bit quantisation) plus runtime overhead and, for generation, a context-dependent cache. Label it an Estimate and confirm by loading the model.

## Cost per unit
`cost per 1k requests = GPU price per hour / (requests per hour at the SLO) x 1000`; for LLMs use tokens. Compare self-hosting against a hosted API at the user's real volume and utilisation - an idle GPU still bills. Take prices from the provider's page on the day, with region and date recorded.
