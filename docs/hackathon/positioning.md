# Positioning: why Sentra is not "another AI wrapper"

Status: proposal for the team, 2026-11-28 overnight. Labels: **MEASURED** (number from a file in this repo), **SOURCED** (public page, link given), **ESTIMATE** (arithmetic from measured inputs, shown), **GUESS** (no data; needs a spike or a human).

## One line

> Sentra finds a real bug in your running app, proves it with a script, fixes it and proves the fix. The clicks run on a 2B vision model on your laptop, and every verdict comes from a script that fails before the fix and passes after it, not from a model's opinion.

## The honest test of each moat claim

The brief listed five moat candidates. Each was checked against `ml/`. Two survive strongly, two survive with caveats, one is dropped.

| Claim | Verdict | Evidence |
|---|---|---|
| **Cheap per run** | **Keep, strongest** | Sonnet per click call: $0.0445 avg on the 164-case eval (`README.md` §1, $44.5/1k) and $0.044/call in race v1 (`ml/step6_click_race/README.md`, $0.264 / 6). With prompt caching it dropped to $0.0025/call (race v2, `ml/runs/click_race_live_v2/summary.json`, $0.0147 / 6). Local 2B on the laptop: $0 marginal; on an L40S: ~$0.03/1k steps (`README.md` §1). So a click is **~80–1,500× cheaper** (ESTIMATE: $0.0025–0.0445 vs $0.00003). |
| **Self-hosted / runs on our own machine** | **Keep** | Tuned UI-Venus 2B runs in-process with MLX on an Apple M3 16 GB, no network: 6.36 GB peak footprint (`ml/step6_click_race/README.md`, Memory). Screenshots never leave the machine on the click path. |
| **Reproducible evidence, not an LLM's opinion** | **Keep, the best judge argument** | Verdict is deterministic by design: repro fails before the patch, passes after (`.ai/architecture/README.md`, Verification row; `docs/features/sentra-fix-verify-prd.md`). Visual check is DOM geometry, no model (`docs/sentra-run/index.md`, Decisions). Our own security slice shows why: a regex floor scored 42/46 with 0 false positives on 26 clean pages, the VLM 14/46 and flagged every clean page (`ml/step7_security/README.md`). We use models only where scripts can't work. |
| **Fast** | **Keep, with a caveat** | On the laptop, full-precision 2B is *not* faster per call: 4.24 s desktop vs Sonnet ~2.5–4 s (`ml/runs/quant_eval_20261128/`, `README.md` §1). But **4-bit at half image scale: 1.0 s desktop / 0.44 s mobile, 23/30 hits vs 24/30 at full size** (`ml/runs/quant_eval_20261128/venus2b_ft_mlx_4bit_at_0.5.jsonl`, MEASURED, n=30, difference not significant). Race v2 on the Mac: local (2 browsers) finished 6 cases at 20.4 s vs Sonnet 35.7 s, same 4/6 hits (n=6, shows it works, not a speed claim). On an L40S: 0.08 s/call (`README.md` §1). Say "faster when quantized or on a GPU", never "faster" flat. |
| **Our own visually fine-tuned model** | **Drop as a headline** | Fine-tuning moved the 8B by +0.0 points (95% CI −4.9 to +4.9) and the 2B by +0.6 (`README.md` §1). The weights are open UI-Venus-1.5 with a LoRA that didn't change accuracy. Claiming "our fine-tuned model is the moat" won't survive one judge question. Reframe: **we picked, measured, quantized and integrated** an open GUI model, and the run's step log (`steps.jsonl`, PRD part 1) is the training data for a future tune. |

Accuracy, said plainly: the 2B hits 67.7% vs Sonnet's 76.8% on 164 held-out targets, about 88% of Sonnet. Most misses are charts and maps: 2B 23% vs Sonnet 50% (`README.md` §1). So Sonnet stays as the **escalation** for clicks the local model misses (the step's expected state didn't appear), which the step log already plans for (PRD part 1, Step log).

## What runs where

| Job | Runs on | Why |
|---|---|---|
| Click grounding (screenshot + instruction → x,y) | **Local UI-Venus 2B (MLX, 4-bit)** | Biggest per-step token sink for a frontier agent: Sonnet's a11y snapshot was 6.8k–15.4k input tokens per step (`ml/step6_click_race/README.md`). |
| Visual check (overflow, clipped text, overlap at 390/1440) | **Deterministic DOM geometry, no model** | `docs/sentra-run/p5.md` |
| Repro run, before/after verify, counting, report | **Deterministic scripts, no model** | `docs/sentra-run/index.md` Decisions; works offline |
| Scenario planning, triage reasoning, writing repro scripts, root cause + fix | **Claude (session model)** | Needs code understanding; this is the frontier's job, and we say so |
| Click escalation when local misses | **Claude Sonnet** | Accuracy gap on charts/maps |

**What this means for "wrapper":** the frontier model writes code and plans. It doesn't look at screens, click, or judge results. Clicks are local, verdicts are scripts.

**Gap (GUESS, needs spike S3):** the planner still needs to know what happened after each click. If we send it the full a11y snapshot, we've rebuilt the token cost we claim to remove. The proposal: the runner returns a compact text result per step (URL, title, whether the expected text appeared, a ≤40-line visible-text diff). The token saving is unmeasured until the spike runs.

## Cost per run vs a frontier-only agent (ESTIMATE)

A 15-step run (the `cost_model.json` assumption, `ml/infra_report/cost_model.json`):

| Setup | Click cost / run | Source |
|---|---|---|
| Sonnet clicks every step | $0.04–$0.67 | 15 × $0.0025–$0.0445 (measured per-call range above) |
| README "Sonnet every step" (incl. planning tokens) | $0.70 | `README.md` §4 |
| Sentra hybrid (README model: 80% replay, Haiku, 10% Sonnet, 5% GPU vision) | $0.019 | `README.md` §4 |
| Sentra on laptop, local clicks | $0.00 marginal + planner tokens | MLX in-process, `ml/step6_click_race/README.md` |
| QA.tech Starter | ~$1.78 per credit ($89 / 50) | SOURCED: [qa.tech/pricing](https://qa.tech/pricing.md) |
| QA Wolf | $2 per 7-min web run | SOURCED: [qawolf.com/pricing](https://www.qawolf.com/pricing) |

Caveat for the deck: planner/fix tokens in a `/sentra` session are not yet measured (`docs/sentra-run/index.md`, Unresolved 1). The honest headline is **"browser steps cost ~$0 and run on-device"**, not "the whole run costs $0".

## Offline

- Works offline: local clicks (MLX in-process), visual check, repro scripts, before/after verify, report build.
- Needs the network: Claude for planning, repro writing and fixes.
- So the demo can show **"Wi-Fi off, and the verification still runs"**. That's true, and it's visual proof that the verdict isn't a model call.

## Competitors

| Product | What it is | Pricing (SOURCED) | Self-host / offline | Where Sentra differs |
|---|---|---|---|---|
| QA.tech | Cloud AI QA agents from natural-language goals | Free trial 10 credits; Starter $89/mo for 50 credits; Growth/Enterprise custom ([pricing](https://qa.tech/pricing.md)) | No self-host listed; Enterprise has SSH tunnels | Local, per-click cost ~0, fixes + verifies |
| QA Wolf | Managed QA service + platform | $2 per 7-min web run, billed in 5-min blocks, 3 free retries ([pricing](https://www.qawolf.com/pricing)); median ACV $83k per Vendr ([vendr](https://www.vendr.com/marketplace/qa-wolf)) | No | No humans in the loop; runs on the dev machine |
| Momentic | AI test authoring + hosted runs | Usage-based; Free tier; Enterprise custom ([pricing](https://momentic.ai/pricing)); ~$250/mo self-serve per Stackpick ([stackpick](https://stackpick.net/pricing/momentic/)) | No | Writes the fix, not only the test |
| Octomind | AI-generated self-healing Playwright tests | **Shut down**: service ended May 2026, "lacking market validation" ([farewell letter](https://octomind.dev/blog/a-letter-to-our-users-customers-and-readers/)) | — | Warning sign: test generation alone wasn't enough. Our pitch is finding and fixing bugs, not authoring tests |
| Playwright Test Agents | Planner / generator / healer agents, shipped in Playwright 1.56, run via Playwright MCP in Claude Code etc. ([docs](https://playwright.dev/docs/test-agents)) | Free; you pay frontier tokens | Runs locally, model is cloud | **The closest "wrapper" alternative.** It authors and heals tests; it doesn't find bugs, fix app code or verify fixes, and every step goes through a frontier model |
| Browser Use | Open-source browser agent + cloud | OSS MIT; cloud infra from $0.02/browser-hour ([pricing](https://browser-use.com/pricing)) | OSS self-host, model is your choice | General agent, not verification; no repro/verify loop |
| Stagehand / Browserbase | OSS SDK + hosted browsers | Free; Developer $20/mo; Startup $99/mo ([pricing](https://browserbase.com/pricing)) | SDK local, browsers hosted | Infra layer, not a product we compete with |
| Claude computer use / OpenAI CUA | Frontier computer-use models | Billed as tokens; screenshots billed as vision input ([Anthropic pricing](https://docs.anthropic.com/en/docs/about-claude/pricing)); OpenAI `computer-use-preview` model page ([OpenAI](https://developers.openai.com/api/docs/models/computer-use-preview)) | No | **This is the "wrapper" baseline**: every screenshot goes to the cloud |

Unverified: Momentic's $250/mo and Browser Use's paid tiers come from aggregators. Check the official pages before putting them on a slide.

## Three use cases with a concrete buyer

1. **Pre-merge regression gate for small teams** (buyer: CTO of a 3–15 dev startup with no QA engineer). Runs on the dev's laptop or a $8/mo VPS (`README.md` §3). The argument is price per run: QA.tech ~$1.78, QA Wolf $2, Sentra's click path ~$0. *Risk:* our input is a local repo, not a PR trigger (`.ai/architecture/README.md`, Input). A PR trigger only has to produce the same `RunInput`, so it's a roadmap slide, not a build item.
2. **Privacy-sensitive apps whose screens can't go to a cloud LLM** (buyer: eng lead at a health/fintech/internal-admin team with PII on screen). Screenshots stay on the machine because the click model is local. *Caveat to state:* the planner (Claude) still sees instruction text and step results. A strict no-cloud mode needs a local planner, which isn't built or measured. Mark it as a direction, not a feature.
3. **Nightly verification of internal tools and agency client sites** (buyer: agency tech lead with 10–50 small sites). Volume makes per-run pricing matter most: 3,000 runs/mo at Sonnet-every-step ≈ $2,100 vs hybrid ≈ $59 (`README.md` §4, ESTIMATE).

**Recommendation for the pitch: lead with use case 1 and keep 2 as the "why local" kicker.** Use case 1 is the one judges recognise instantly. Use case 2 is what makes the local model necessary rather than merely cheaper.

## The "wow" moment (choice)

**Chosen: a real bug in a real app, found, reproduced, fixed and verified live, with a meter showing the clicks came from the laptop. Then Wi-Fi off, and the verification still passes.**

Beats on screen (details in `demo-script.md`):
1. A live step meter during the run: `clicks: local 2B 14 · $0.00 · 1.0 s median | if Sonnet: $0.04–$0.62`. The "if Sonnet" price comes from the measured per-call range, labelled as such. Never fake it.
2. The repro script fails on the original app (red), passes on the fix worktree (green).
3. Wi-Fi off, re-run `verify`: still green. "No model was asked whether the fix works."

Rejected alternatives:
- **Click race as the hero** (`apps/main-fe` race view). It proves speed and cost but not a product. It's also n=6, and the current replay mock overstates it (see `state.md`, Contradictions). Keep it as a 20-second deck clip, not the demo.
- **Full offline run.** Impossible today: the planner and fix writer need Claude.
- **Security pass.** Our own data says the model loses to a regex (`ml/step7_security/README.md`), and A01/A07 aren't measurable yet. Not a moat on stage.

## Questions to settle before the pitch

- Does the planner get page text, a compact step result, or nothing? (Affects use case 2 and the token claim.) → spike S3.
- Which real bug do we demo? It must come from a real run on MilitarySpend (PRD "No bugs are planted"). If the run finds nothing that reproduces, the fallback is the "No confirmed bugs" report (PRD part 1), which is a much weaker demo. → run a find-only pass on Day 1 morning.
