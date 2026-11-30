# Sentra

Personal, local-only, headless verification tool. Claude Code runs `/sentra` against a locally running app: it maps the app, tests it with parallel agents, collects evidence, reproduces each failure, fixes it in a worktree, verifies the fix and builds an HTML report.

## How it works
1. **Map** the app and plan scenarios (`apps/runner`, headless Playwright, Chromium only).
2. **Test** with Functional and Chaos agents; Visual is a deterministic geometry check. The runner makes no model calls.
3. **Reproduce** each failure with a recorded replay, then **fix** it in a git worktree.
4. **Verify** the patch against the same profile; the verdict is Verified or Unverified. Counts come from files on disk, not agent summaries.
5. **Report**: one local HTML file under `.sentra/reports/<run>/`.

Limit: no end-to-end run on a real target app is proven yet. The demo fixture is.

## Quick start
Prerequisites: Node 22+, Claude Code.
```bash
npm install            # also installs the pinned Chromium
npm start              # demo app on 5190, runner on 5182
npm run demo:verify    # good patch -> Verified, regression patch -> Unverified
```
In Claude Code, inside the repo under test with its app running, type `/sentra`. The skill lives in `.ai/skills/sentra` (copies in `.claude/skills/` and `~/.claude/skills/`). For the demo fixture use `.demo/app` at `http://127.0.0.1:5190`.

## Parts
| Path | What |
|---|---|
| `apps/runner/` | Local daemon + CLI (`sentra-runner`, port 5182), pinned Playwright 1.65.1 |
| `packages/contracts/` | Zod run schema shared by every stage |
| `packages/local-vision/` | Local vision model bootstrap |
| `sentra-fidelity/` | Browser fidelity probes, profiles and scorer (`npm run profile`, `score`, `check`, `prove`; see its README) |
| `.demo/app` | Demo fixture app |
| `.ai/`, `AGENTS.md`, `CLAUDE.md` | Agent instructions, architecture, patterns, skills |

Research code and models (click grounding, infra benchmark) moved to `~/dev/personal/sentra-ml/`.

## Upcoming
Speed, a local untuned click model, a fidelity compat layer and Codex support. Plan: [docs/sentra-local/index.md](docs/sentra-local/index.md).

## Research findings
Measured on an internal test app (Vite + React). Architecture: replay first, accessibility tree for normal steps, vision model as fallback. Reports live in `~/dev/personal/sentra-ml/`.

### 1. Click grounding: can a small open model replace Sonnet?
Eval: 164 targets on 16 held-out routes, scored by whether the click lands on the target. Training data came only from 39 separate routes.

| System | Overall | Charts/maps | Named labels | Time/step | $/1k steps |
|---|---|---|---|---|---|
| Sonnet 5.5 (`claude -p`, accessibility refs) | **76.8%** | **50%** | 90% | ~4 s | $44.5 |
| Haiku 5.5 | 69.5% | — | — | ~4 s | ~$1.9 |
| UI-Venus-1.5 8B untuned | 71.3% | 38% | 87% | 0.27 s (L40S) | ~$0.08 |
| UI-Venus-1.5 8B tuned (LoRA) | 71.3% | 32% | 91% | 0.25 s | ~$0.08 |
| UI-Venus-1.5 2B untuned | 67.1% | 23% | 90% | 0.08 s | ~$0.03 |
| UI-Venus-1.5 2B tuned | 67.7% | 23% | 91% | 0.08 s | ~$0.03 |
| Qwen3.5-4B tuned (Together) | 61% | 28% | — | Mac MLX | — |
| Fuzzy text match (floor) | 40.2% | — | — | — | $0 |

- **Tuning was not worth it with this data.** The 8B moved +0.0 points (95% CI −4.9 to +4.9; 9 targets fixed, 9 broken), the 2B +0.6. The 8B got worse on charts because training used named-marker instructions while the eval uses visual, position-based ones.
- **The systems complement each other.** A perfect router would hit 86.6%, but routing on instruction text tops out at ≤67%, so routing needs a confidence signal.
- **Spend:** Together $8, RunPod ~$2.85.

### 2. Infra capacity (Contabo VPS 20: 6 vCPU, 12 GB)
Virtual devices are Docker containers (Redroid Android + Playwright browsers). The VPS has no KVM, so VMs and microVMs can't run on it.

| Mode | Best level | Steps/min | p95 task time | RAM per agent | Breaks at |
|---|---|---|---|---|---|
| Separate contexts in one browser | 20 agents | 880 | 7.5 s | ~38 MB | stayed at 100% success to 30, but p95 = 15 s |
| Separate Chromium processes | 13 agents | 980 | 4.2 s | ~78 MB | 30 agents (42% success) |
| One container per agent | 13 agents | 907 | 3.8 s | ~110 MB | 20 agents (81% success) |

- CPU is the bottleneck, not RAM.
- Headed browsers and continuous video both cost 35–60% of throughput. Run headless; record video only on failures.
- Browser infrastructure costs ~$0.000001/step. **Cost is the LLM.**

### Next experiments (planned, not started)
1. Confidence routing: agreement between 2B and 8B (free, offline), then logprob + verifier.
2. Missing-target detection (`[-1,-1]` refusals, near-miss negatives).
3. Instruction translation (Haiku/Sonnet rewrites instructions for the 2B).
4. GPU concurrency (1–20 agents on one L40S).
5. Complete 5–20-step workflows: planner + locator vs Sonnet only.
6. Chart data gap: more chart screens with visual, position-based instructions. This is the biggest accuracy lever.  
