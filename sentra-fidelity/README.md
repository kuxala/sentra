# sentra-fidelity

Measures selected observable differences between stock Chrome on genuine operating systems and configuration-only profiles. Node 22+, TypeScript, Playwright; no app/test/UI frameworks. `pngjs` decodes screenshots.

## Run

```sh
cd sentra-fidelity
npm ci
npx playwright install --with-deps chrome
npm run baseline
npm run baseline -- --out runs/repeat-real
npm run prove -- --repeat runs/repeat-real
npm run profile -- windows
npm run score
```

Stock Google Chrome is required: `CHROME_PATH` can select its executable. Chromium is never silently substituted. Baselines are created at `baselines/<os>/<exact-chrome-version>/`; existing baseline directories cannot be overwritten. Repeats use a new `--out` path. Raw run JSON contains every probe result, all element boxes, screenshot paths, Chrome full version, OS/build/architecture and source hashes. Probe failures are saved and return nonzero. Outputs and dependencies are gitignored.

`npm run profile -- windows` reads `profiles/windows.json`; substitute `macos` for the other profile. Runs are in `runs/<profile>-<timestamp>/`. `npm run score` compares the last profile against its genuine same-major target baseline and writes `reports/<run>/report.json` and `report.html`. Without a target baseline, a profile capture can run but cannot be scored or establish target fidelity. Flags/CDP changes only: no CSS repainting, JS navigator shims, Chromium patches or proprietary fonts.

Explicit selection:

```sh
npm run profile -- windows --out runs/windows-candidate --baseline baselines/windows/CHROME_VERSION
npm run score -- --run runs/windows-candidate --baseline baselines/windows/CHROME_VERSION --out reports/windows-candidate
npm run prove -- --repeat runs/linux-repeat --windows-baseline baselines/windows/CHROME_VERSION
npm run typecheck
npm run check
```

The profile's `useReferenceIdentity` copies observable UA/client hints from the selected baseline when available. This fits identity to known reference data; it is NOT independent OS validation. Without that baseline, configured identity uses the actual Chrome version. `fonts` configures only CDP's generic font-family choices; it cannot install Segoe UI, replace system-ui or supply missing emoji. `modifierKey` drives actual OS shortcuts; it does not fake selection/copy results. Both fixed Control+A and Meta+A are tested independently. Real mode changes no platform/font/media settings; deterministic viewport/DPR and animation/caret suppression are shared measurement controls.

## Baselines

Reference baselines live in `reference-baselines/` (Chrome 158.0.8127.89). The CI capture workflow was removed; recapturing Windows needs a real Windows machine.

## Fixed scoring contract

- **Layout:** share of matched element boxes where x, y, width and height all differ by at most 1 CSS pixel. Missing/extra elements fail. Layout probe JSON is additional named diagnostics, not extra boxes in this denominator.
- **Text:** share of scalar observations matched; numeric metrics tolerate at most 1 CSS pixel. Strings match exactly.
- **Pixels:** share of screenshots passing a fixed YIQ perceptual pixel-difference threshold 0.1 and maximum different-pixel share 0.01. Size differences count. Each report includes expected/actual/diff PNGs; tiny localized defects can fall below this viewport-level limit.
- **Identity and input:** share of exact scalar observations matched; missing/extra JSON fields fail. No identity/version normalization.
- There is no overall number. Probe failures are measurement errors, not platform defects. Residual profile mismatches are listed under `notSimulable`, meaning not reproduced by the declared flags/CDP configuration, not a proof of impossibility under all possible tools.

Thresholds are fixed before comparison in `experiment.json` and code. Never loosen them or edit a baseline to improve a score. Different probe hashes or Chrome majors stop scoring. Full Chrome patch versions may differ within a major; they are reported and can still affect results.

## Current evidence

Score reports are generated locally under `reports/` (gitignored) by `npm run score`; none are committed. Last recorded summary: [docs/research/findings.md](../docs/research/findings.md).

## Prior experiments (2026-11-28)

Recorded before P8 deletes `feat/sentra-fidelity-20261128`, `feat/windows-layout-20261128`, `feat/font-capture-experiments` and the uncommitted experiment worktree. Sources: `sentra-fidelity/analysis/font-and-capture-experiments/README-results.md` (E0-E9; uncommitted in the experiment worktree) and `sentra-fidelity/windows-layout/evidence/report.md` (Linux layer; on `feat/windows-layout-20261128`).

Setup: v2 corpus of 74 probes, frozen split 57 tuning / 17 held-out (185/51 layout, 93/48 text, 40/0 input, 8/0 identity, 57/17 pixel observations). All profiles ran as Linux amd64 Chrome 158.0.8127.88 in one pinned Docker image (emulated on Apple Silicon). Genuine Windows/macOS references were native GitHub runners at 158.0.8127.89. Thresholds were frozen: 1 CSS px for layout/text, exact input, YIQ 0.1 for pixels. Held-out was sealed; held-out input/identity 0/0 means untested, not passed. Counts are dependent fixture observations, not bug recall or OS equivalence. Deltas are stock Linux to profiled, passed/total. "Win" is the Windows target, "mac" the macOS target.

| Exp | What was tried | Delta | Verdict |
|---|---|---|---|
| E0 | Reproduce published results on the old 28-probe corpus | Win layout 81/98, text 6/12 vs published 79/98, 5/12; mac 81/98, 5/12 | Dropped: environment offset, not an improvement |
| E1 | Win/mac capture settings: no `--hide-scrollbars`, no forced hover flags, headed | Win tuning layout 140 to 140/185, text 71 to 71/93; held-out layout 36 to 38/51, text 38 to 39/48. mac tuning layout 154 to 149/185 (8 introduced) | Headed kept (headed and headless differ on every OS); no tuning gain |
| E2 | Win: install MS core fonts + Selawik + Segoe UI alias | Tuning layout 140 to 142, text 71 to 72; held-out layout 36 to 42, text 38 to 40 (vs E1: 3 tuning and 5 held-out fixed) | Kept. Bundled: per-font contribution not isolated |
| E3 | Win: actual Windows default-family overrides | Tuning +0; held-out layout 42 to 40, text 40 to 39 (3 introduced) | No gain, lost held-out. Stays in the frozen chain (E4-none's parent); not retuned after viewing held-out |
| E4 | Win: hinting none vs slight | Numeric counts identical (142/185, 72/93); only pixel share moved (0.17165% none vs 0.17346% slight) | None chosen on tuning pixel share only. Did not prove fractional widths |
| E5 | mac: overlay scrollbar (drop `FluentOverlayScrollbar`) | No change (149/185). Overlay gutter 0 px vs the genuine Mac's 15 px | Dropped: zero gutter is configurable but wrong for this reference. A real gutter needs classic scrollbars |
| E6 | mac: command-bearing Cmd key events | Tuning input 29/43 to 36/42 (8 fixed). Denominator changes with event structure, so not 8 distinct bugs | Kept. Ctrl behaviour still differs. Held-out input untested |
| E7 | mac: Croscore clone aliases | Broad aliases changed `system-ui`: INVALID (layout 149 to 144, text 76 to 70). E7r (scoped, Noto Sans `system-ui` kept): 149/185, 76/93 | Dropped: no numeric gain over E6 |
| E8 | Identity on all 8 surfaces (page, frames, popup, context, workers) | Pure CDP failed preflight at 5/8 surfaces (profiled identity 2/8 in every run). E8r (JS worker getters + early service-worker resume): 8/8 post-startup. Rendering and input unchanged | Kept as consistency only. Getters are page-detectable; service-worker code may run before the override |
| E9 | Same-file font control: which vertical-metrics table each OS reads | Linux/mac read `hhea`; Windows reads OS/2 `usWin*` plus `hhea` lineGap. Patching `hhea` in one OFL Selawik copy: control 9/12 to 12/12, pixel share 1.5865% to 0.8119%; Win suite vs E4-none layout 142 to 149/185, text 72 to 76/93; held-out layout 40/51 (no change), text 39 to 40/48 | Largest single win. Mechanism INFERRED from a fitted model, not observed inside Chrome. No mac suite run on the derived image |
| Linux layer (`windows-layout`) | Docker layer: `hhea` to `usWin` patch of web fonts through route interception (advances kept; `USE_TYPO_METRICS` fonts untouched), MS core fonts, renamed metric-patched Selawik for Segoe UI/system-ui, fontconfig aliases, no `--hide-scrollbars` | Tuning layout 140 to 156/185, text 71 to 79/93; held-out layout 36 to 44/51, text 38 to 42/48; 8 web fonts layout 28 to 32/32, text 23 to 24/24; typo-bit control 4/4. 56 misses remain (43 tuning, 13 held-out), each listed in its report | Kept as the reference design for P6. Pixels never moved (2/57 in every Linux experiment) |

Frozen decisions (`final-decisions.json`, 2026-11-28): Windows = E4-none chain + E8r; macOS = E7r + E8r; no further tuning.

Controls: removing the experimental font directory and re-running all 74 stock probes reproduced stock exactly (236/236 layout, 141/141 text, 40/40 input, 8/8 identity, 74/74 screenshots), so the stock column has no hidden font gains. Headed vs headless is not equal on any OS (mac layout 235/236, Linux input 36/40, full UA string differs).

Not fixable by configuration (measured or classified in the miss lists):
- Rasterisation and subpixel advances: screenshots 2/57 (Win) and 1/57 (mac) in every run. E4 hinting moved pixels only. Real-vs-real runs can themselves fail the pixel cutoff.
- Native form-control geometry: `layout-date`, `layout-text-input`, and the `input-*` editor and copy boxes.
- Segoe UI and system-ui widths: Selawik is a substitute (8 layout and 8 text misses on `text-v2-segoe-ui-*` and `text-v2-system-ui-*`).
- Segoe UI Emoji against the fallback (`text-emoji`).
- Consolas and Sylfaen are not in the MS core set, so glyph and script fallback differs (`text-v2-default-serif`, `text-v2-default-sans-serif`, `layout-v2-button`, `layout-v2-input`, held-out `layout-v2-select`, `text-v2-default-cursive`).
- Quoted `monospace` in the frozen `text-monospace` probe resolves to Times New Roman on Windows.
- Worker and service-worker identity before the override runs.
- Clipboard and OS dialogs.

Caveats for the macOS-host runner: every number above is Linux Chrome. Scrollbar (E5), Cmd/Ctrl (E6) and E9 were not re-measured on a macOS host. macOS already ships Arial, Verdana, Georgia, Courier New and Times New Roman. No proprietary font is committed.

`sentra-fidelity/tools/patch-metrics.py` (`feat/windows-layout-20261128`, 64 lines, Python + fontTools): not brought to main in Slice A. Decision: Slice C copies it with `git show feat/windows-layout-20261128:sentra-fidelity/tools/patch-metrics.py` only if E9's same-file control reproduces on macOS and the measured gain is kept. Slice C must then choose between a fontTools dependency and a TypeScript port of the same `hhea` rewrite.

P6 outcome: copied (with a style-aware rename) and used once, offline, to build the two committed fonts in `apps/runner/src/browser/compat/fonts/`; no runtime fontTools dependency. E9's same-file control was not re-run on macOS; the kept gain is the measured suite result (Segoe UI line height, tuning and held-out). Web-font `hhea` patching through route interception was not built.

## Runner bridge (P6)

`npx tsx src/run.ts --via-runner <profileId>` captures the same probes through the runner's compat code (`@sentra/runner/public`: context options, identity, fonts, aliases, input dispatch, scrollbar launch, session-open checks). `--probes <dir>` scores another probe folder, `--scrollbars hidden|shown` matches the baseline's capture flags (the 26-probe references were captured with Playwright's `--hide-scrollbars`, the v2 references without). Pin Chrome with `CHROME_PATH` (Chrome for Testing 158.0.8127.89). Summary scores are in [docs/research/findings.md](../docs/research/findings.md). Misses that configuration cannot fix on a macOS host are listed below.

Unfixable by configuration on a macOS host (measured or classified there): Windows DirectWrite/ClearType rasterisation; native form-control geometry (text input, date, select in held-out); `system-ui` (no Chrome control on macOS); Segoe UI Emoji; exact Segoe UI widths (Selawik substitute); Consolas and Sylfaen; real clipboard and native dialogs; dedicated-worker `navigator.platform`; headed vs headless differences.

## What these scores do not cover

26 static offline pages, one behavior each. No arbitrary apps, server behavior, native OS APIs/dialogs, browser extensions, real touch hardware, mobile GPU/CPU, Safari/WebKit, Firefox, Android or iOS. Missing proprietary fonts and OS-specific rasterization cannot be solved by a UA flag. Runs are headless with fixed 1280×900 viewport and DPR 1 by default; they do not measure headed desktop fidelity. Clipboard and keyboard behaviors are observed through real browser events, not patched JavaScript return values. Baseline fonts, runner OS updates and Chrome patch changes can affect repeatability; no identical real-world performance is implied. Profile tuning uses these known fixtures (development data); held-out validation is not included.
