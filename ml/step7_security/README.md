# Step 7: security audit on the same screens as the QA run

Research, not product. `.ai/architecture/README.md` currently decides *"No security or performance agents"*.
This folder changes that decision if it works, so it needs an ADR before any of it moves out of `ml/`.

## What this is

A GUI security-audit slice: a fixture app with planted weaknesses, a label catalog, a capture harness that
asserts the labels against the live page, SFT files, and an eval with a deterministic floor.

It answers one question: **does a small vision model add anything over a scraper for security findings that
are visible on screen?** Not "can it find backend bugs" — a screenshot cannot prove an authorization bug, an
exposed `.env` or a missing rate limit. Only the rendered symptom is visible.

## Why the label is not the screenshot

The obvious dataset (`screenshot -> "A01"`) teaches appearance. A page that lists *Bob's* order looks exactly
like one that lists *Alice's*; the difference is the session, the URL and the API response. Every case therefore
carries the context an agent actually has at the moment it looks at a screen:

```json
{
  "case_id": "a10_stacktrace_raw",
  "page_id": "a10_stacktrace_raw__desktop",
  "injection": "a10.stacktrace.raw",
  "role": "user",
  "route": "/orders",
  "viewport": "desktop",
  "split": "train",
  "http_status": 200,
  "findings": [
    {
      "owasp": "A10",
      "type": "stack_trace",
      "selector": "#trace",
      "instruction": "Click the raw stack trace error text",
      "box": [20, 249, 940, 160],
      "point": [490, 329]
    }
  ],
  "body_text": "…",
  "screenshot": "pages/a10_stacktrace_raw__desktop/screenshot.png"
}
```

Three deliberate choices:

- **`findings` is a list.** One screen can leak a stack trace and print `NaN`. A single `owasp` field would have
  to throw one of them away.
- **No `confidence`.** A model trained on `0.87` imitates the number, not the uncertainty. Calibrate after eval.
- **`box`/`point` come from the DOM**, not from the model. The classifier arm returns types; the locator arm
  returns `[x,y]`, the same format and grading as step 4/6, so its numbers stay comparable with `venus2b_ft`.

The catalog (`inject_catalog.json`) is the planted-bug manifest. `capture_security_cases.py` asserts every
`expect` block against the live page and **refuses to write the dataset** on a mismatch, so a label cannot
quietly stop describing the app. The model never sees the catalog.

## Files

| File | What |
|---|---|
| `lab_app.cjs` | Fixture app, stdlib Node on 127.0.0.1:5189. Login + roles (`alice`, `bob` user, `dana` admin), orders, checkout, paywall, admin, static, API docs. `/__login`, `/__inject`, `/__reset` are lab controls. `.cjs` because the repo root sets `"type": "module"` |
| `inject_catalog.json` | 23 cases: 10 injection variants, 13 clean twins. Each finding has `owasp`, `type`, evidence `selector` and a locator `instruction` |
| `capture_security_cases.py` | Role → injection → route → screenshot + a11y snapshot + DOM boxes + status, with assertions |
| `security_tasks.py` | Prompt, vocabulary, answer format, parser. Single source of truth for build and eval |
| `build_security_data.py` | `mlx/` (Qwen chat rows), `pod/` (ms-swift rows), `grounding/` (`[x,y]` rows) |
| `run_security_eval.py` | Arms `oracle`, `floor`, `model`, `locator`; exact-set, micro P/R, clean-FP, split and per-OWASP metrics |

## Run

```bash
cd ml
node step7_security/lab_app.cjs &                                   # :5189
./.venv-vlm/bin/python -I step7_security/capture_security_cases.py  # -> data/security/
./.venv-vlm/bin/python -I step7_security/build_security_data.py     # -> data/security/{mlx,pod,grounding}/
./.venv-vlm/bin/python -I step7_security/run_security_eval.py --arms oracle floor
./.venv-vlm/bin/python -I step7_security/run_security_eval.py --arms model --model models/qwen35_4b_ft_4bit
./.venv-vlm/bin/python -I step7_security/run_security_eval.py --arms locator --model models/venus2b_ft_mlx
```

Pod training (UI-Venus) reuses step 4's recipe; `pod/` rows expect the folder at `/workspace/security/`:

```bash
rsync -a ml/data/security/ pod:/workspace/security/
swift sft --model inclusionAI/UI-Venus-1.5-2B --model_type qwen3_vl \
  --dataset /workspace/security/pod/train.jsonl --val_dataset /workspace/security/pod/valid.jsonl \
  --tuner_type lora --lora_rank 16 --lora_alpha 32 --target_modules all-linear --freeze_vit false
```

No security stage is added to `step4_gui_venus/pod_job.sh` yet: training 20 positives would prove nothing.

## Dataset as captured (MEASURED 2026-11-28)

- 46 cases: 23 catalog entries × 2 viewports (1440×900, 390×844)
- 20 cases with findings, 26 clean; 22 locator targets (`a10_nan_value` has two)
- 30 train / 16 valid cases. Validation is by **unseen variant and route**: `a10.stuck.spinner`,
  `a02.directory.listing`, `a02.version.banner` and every `/premium`, `/admin/users`, `/login`, `/static`,
  `/api-docs` case. Nothing in valid shares an injection with train except the clean twin of a seen page.
- All labels asserted live; capture fails on any status, selector, text or emptiness mismatch.

## Eval (MEASURED 2026-11-28)

`n = 46`, one sample per case, exact set equality on `(owasp, type)`:

| Arm | Exact | Type micro P / R | Clean pages without FP | Notes |
|---|---|---|---|---|
| oracle | 46/46 (100%) | 1.00 / 1.00 | 26/26 | Harness sanity |
| floor (a11y text + regex) | 42/46 (91.3%, 95% CI 80–97%) | 0.90 / 0.90 | 26/26 | Misses both blank screens; adds `nan_or_undefined` to the `undefined` toast |
| model (Qwen3.5-4B point-FT, MLX) | 14/46 (30.4%, 95% CI 19–45%) | 0.30 / 0.70 | **0/26** | p50 6.7 s, max 14.6 s per screen. Flags a finding on every clean page |
| locator (UI-Venus 2B tuned, MLX) | point-in-box 18/22 (81.8%, 95% CI 61–93%) | — | — | p50 2.8 s per finding instruction; A02 8/10, A10 10/12 |

The model arm is the current point-grounding fine-tune, never trained on security labels. It over-reports
everything (`fp=32`), so its 30% is not a starting quality level to improve from — it is evidence that a
grounding model does not become an auditor by being asked to.

The floor is the arm that matters. Text-visible weaknesses (stack trace, debug panel, directory listing,
default page, API docs, version banner) are **solved by a regex**. A model earns its place only on the visual
ones — blank screen, stuck spinner, and later ambiguous cases — and on pages where the a11y tree lies.

That is the honest result of this slice: **do not train a VLM to detect stack traces.**

## Metric definitions

- **exact** — predicted `(owasp, type)` set equals expected. All-or-nothing, one number per case.
- **type micro P/R** — over type presence, so a correct `A10` with the wrong type still costs.
- **clean FP** — clean cases with any finding. The number that kills an over-eager auditor.
- **split=train / valid** — memorisation vs transfer. Quote valid, not train.
- **locator point-in-box** — point inside the evidence box, same rule as step 3's `hit_target_index`.

## Limits

- 20 positives over 10 types is a **harness**, not a benchmark. CIs are ±10–20 points.
- One app, one framework, two viewports, English, no theme/locale/zoom variation. Real screens vary more.
- Only A10 and A02. A01, A06, A07 need a role or state *pair* (`user vs admin`, `before vs after submit`) and
  backend evidence (status, response body), not a single screenshot.
- Injected positives are cleaner than real ones: a real debug page has no helpful `id="debug-panel"`.
- The model arm sees the image only. The floor sees a11y text. That asymmetry is deliberate — it reproduces
  the product's replay/a11y-first, vision-fallback split — but it is not a like-for-like comparison of
  detection quality.

## Next

1. **A01 + A07 with pairs.** Same route as two roles, same page before/after logout: the task becomes
   `(screenshot, role, http_status) -> finding`, and `/admin` 200-for-user is the label.
2. **Backend evidence.** Capture the response body and status for every case; grade "evidence points at the
   leaked record", not "looks like a leak".
3. **Variant expansion before model training.** 10 types × 10 renderings (framework, theme, error style,
   locale) before any fine-tune; otherwise 20 positives is a memorisation test.
4. **A06 before/after.** Double submit and editable price need two captures and a diff, not one screen.
