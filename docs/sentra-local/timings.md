# Sentra local timings

## P6 fidelity

Measured 2026-11-30 on this Mac (macOS 26.6, arm64). Every score line: Chrome for Testing **158.0.8127.89** (mac-arm64, `CHROME_PATH`, downloaded with `@puppeteer/browsers@2.10.5`), Playwright 1.65.1, headless. Baselines: genuine Windows Chrome 158.0.8127.89. Thresholds unchanged (1 CSS px layout/text, exact input/identity, pixels 1% at YIQ 0.1). Counts are dependent fixture observations, passed/total, not OS equivalence. Coverage wording: simulated Windows/mobile Chrome conditions.

Arms (one change per arm, same probes, same Chrome):
- **stock `windows`**: the old fidelity profile (`profiles/windows.json`), `npm run profile -- windows`.
- **`windows-chrome --via-runner`**: the runner's real compat code (`apps/runner/src/browser/compat/`) through `@sentra/runner/public`. Median of 3 (all 3 identical).
- **`macos` control**: old macOS profile against the macOS baseline (harness sanity on this host).

### Tuning (26-probe main suite, `reference-baselines/windows/158.0.8127.89`, captured with Playwright's `--hide-scrollbars`, so both arms run `--scrollbars hidden`)

| Category | P1/P2 start | stock `windows` (re-run) | `windows-chrome` via runner (x3) | Delta vs start | Target | macOS control |
|---|---|---|---|---|---|---|
| Layout | 262/276 (94.9%) | 262/276 | **266/276 (96.4%)** | +4 | ≥ 266 met | 275/276 |
| Text | 18/24 (75%) | 18/24 | **21/24 (87.5%)** | +3 | ≥ 20 met | 24/24 |
| Input | 28/36 (77.8%) | 28/36 | **35/35 (100%)** | +7 passed, 0 failed | ≥ 34/36 met (see note) | 35/35 |
| Identity | 24/24 (fitted) | 24/24 | 24/24 (values from the genuine baseline) | 0 | 24/24 met | 24/24 |
| Pixels (report only) | 26/26 reported | 25/26 | 25/26 | n/a | report only | 25/26 |

- Input denominator: 35, not 36. With working copy/paste the probe's `events` array has 2 fields instead of an empty-array field; the denominator follows event structure (as in E6). No input observation fails.
- Pixels 25/26 in every arm: the Windows reference has no `input-copy-paste.png` (screenshot-read error), not a rendering result. P1's 26/26 is not reproduced by any arm.
- Introduced mismatches vs stock `windows`: **0**. Fixed: 15 (8 input, Helvetica 2, Segoe UI 5).

### Held-out (17 v2 probes, `probes-heldout/`, never used for tuning)

Baseline: genuine Windows v2 headless reference `repeat-0` (no `--hide-scrollbars`), restricted to the 17 held-out probes; both arms run with scrollbars shown to match that capture. Input and identity are 0/0 there (untested, not passed).

| Category | stock `windows` | `windows-chrome` via runner (x3) | Delta |
|---|---|---|---|
| Layout | 134/154 | **136/154** | +2 |
| Text | 36/48 | **37/48** | +1 |
| Pixels (report only) | 16/17 | 16/17 | 0 |

No held-out regression; 0 introduced, 3 fixed (`text-v2-segoe-ui-16-700` html/body/height). The changes were fixed before any held-out score was produced; nothing was tuned afterwards.

### Remaining misses, classified (windows-chrome)

Tuning (10 layout, 3 text):
- Native form-control geometry (unfixable by configuration): text input 177 vs 153 px (`layout-text-input`, `input-select-all-*`, `input-copy-paste` source/destination: 5 boxes, 1 field), `layout-date` 116.3 vs 124.3 (box + field).
- `system-ui` (unfixable on a macOS host: no `Page.setFontFamilies` key, `@font-face` cannot override the generic, `--system-font-family` ignored on macOS): `text-system-ui` html/body/sample + width/height.
- Segoe UI Emoji vs Apple Color Emoji: `text-emoji` box + width.

Held-out (18 layout, 11 text): `system-ui` x4 probes incl. `text-v2-wrap-latin` (system-ui), `text-v2-default-cursive` (Windows cursive = Comic Sans MS; the fonts axis has no cursive key; observed on held-out, so not acted on), `text-v2-default-monospace` (Consolas absent, Courier New substitute), `layout-v2-select` 169 vs 173 (native control), `text-v2-segoe-ui-16-700` width (Selawik is a substitute).

### Identity surfaces (windows-chrome)

- Page, same-process iframe: UA, `navigator.platform`, client hints match the declared values.
- Dedicated worker: UA and every client hint inherited from the page override; `navigator.platform` stays `MacIntel`. `Target.setAutoAttach` reaches the worker and Chrome accepts the override there, but `navigator.platform` is unchanged, so auto-attach adds nothing and is not used. No JS getters installed. Service workers are blocked by the pool. Shared workers, popups before the override lands: not measured.
- Found in the runner smoke (`openExecutionSession`, stock Chrome 158.0.8127.88): detaching any extra CDP session on the page reset `navigator.platform` to `MacIntel` (UA kept). `compat/input.ts` therefore keeps one input session per page and never detaches; every runner/bridge score above was re-run after that fix (unchanged).

### android-chrome (no Android baseline, index question 3)

Accepted on identity read-back and touch only: UA, `navigator.platform` `Linux armv8l`, client hints (Android, mobile, formFactors Mobile) read back as declared; touch: `maxTouchPoints` 1, `ontouchstart` true, coarse pointer, touch pointer events. Identity values are representative, not device-captured. Real phones usually report more than 1 touch point.

### Reproduce

```bash
export CHROME_PATH="$HOME/.cache/chrome-for-testing/chrome/mac_arm-158.0.8127.89/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
cd sentra-fidelity
npx tsx src/run.ts --profile windows --out runs/stock && npx tsx src/score.ts --run runs/stock
npx tsx src/run.ts --via-runner windows-chrome --scrollbars hidden --out runs/wc && npx tsx src/score.ts --run runs/wc
npx tsx src/run.ts --profile macos --out runs/mac && npx tsx src/score.ts --run runs/mac
# held-out: copy the 17 held-out probes of feat/sentra-fidelity-20261128 (analysis/font-and-capture-experiments/split.json heldOut) into probes-heldout/,
# derive baselines/heldout/windows/158.0.8127.89 from the v2 Windows headless repeat-0 reference (subset, suiteHash over probes-heldout/), then
npx tsx src/run.ts --profile windows --probes probes-heldout --scrollbars shown --baseline baselines/heldout/windows/158.0.8127.89 --out runs/stock-ho
npx tsx src/run.ts --via-runner windows-chrome --probes probes-heldout --baseline baselines/heldout/windows/158.0.8127.89 --out runs/wc-ho
npx tsx src/score.ts --run runs/wc-ho --baseline baselines/heldout/windows/158.0.8127.89
```

Reference baseline screenshots are git-ignored; copy them from the main checkout's `sentra-fidelity/reference-baselines/*/*/screenshots/`. The required fonts must be installed (see `apps/runner/src/browser/compat/fonts/`).
