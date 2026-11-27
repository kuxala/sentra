# Step 5: infra capacity and unit economics benchmark

| File | Runs on | What it does |
|---|---|---|
| `testapp.js` | VPS (docker, `qalab-net`, not exposed) | Isolated test app. The `buggy` build has a seeded cart-total bug and a reflected-XSS search; `fixed` has both repaired. |
| `agent.js` | VPS (Playwright 1.49.1 container) | Scripted agents for the four workloads: functional QA, authorized XSS check, bug reproduction and repair verification. Each step takes an accessibility snapshot. Capture modes: none, stream (screenshot every step plus a 2 fps live stream), or video. |
| `bench.sh` | VPS | Concurrency ladder (1/5/10/13/20/30) for shared-browser contexts, separate Chromium processes and one container per agent. Also covers headed (Xvfb) vs headless and stream vs video. Samples CPU, RAM, swap, disk and network every second, with safety aborts. |
| `planner_eval.py` | Mac | Replays the recorded steps through Haiku 5.5 and Sonnet 5.5 via `claude -p`, recording tokens, cost and latency. |
| `analyze.py` | Mac | Metrics, sustainable concurrency, cost per run and per verified bug, projections and the HTML report. |

## Reproduce

```bash
rsync -a step5_infra/{agent.js,testapp.js,bench.sh} contabo:/root/qalab/bench2-src/
ssh contabo 'chmod +x /root/qalab/bench2-src/bench.sh; cd /root/qalab && ./bench2-src/bench.sh matrix'   # then: resume
rsync -a --exclude shots --exclude video contabo:/root/qalab/bench2/ runs/infra_bench/raw/
rsync -a contabo:/root/qalab/bench2/dump-steps/steps.jsonl runs/infra_bench/
./.venv-vlm/bin/python step5_infra/planner_eval.py --reps 3 --workers 6
./.venv-vlm/bin/python step5_infra/analyze.py      # -> results/infra_report/index.html
```

Requires the existing qalab setup on the VPS: Docker, the `qalab-net` network, the `mcr.microsoft.com/playwright:v1.49.1-noble` image and `/root/qalab/app/node_modules`.
