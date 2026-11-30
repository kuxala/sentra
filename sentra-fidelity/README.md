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

Score reports are generated locally under `reports/` (gitignored) by `npm run score`; none are committed. Last recorded numbers: `docs/sentra-local/p1-handoff.md`.

## What these scores do not cover

26 static offline pages, one behavior each. No arbitrary apps, server behavior, native OS APIs/dialogs, browser extensions, real touch hardware, mobile GPU/CPU, Safari/WebKit, Firefox, Android or iOS. Missing proprietary fonts and OS-specific rasterization cannot be solved by a UA flag. Runs are headless with fixed 1280×900 viewport and DPR 1 by default; they do not measure headed desktop fidelity. Clipboard and keyboard behaviors are observed through real browser events, not patched JavaScript return values. Baseline fonts, runner OS updates and Chrome patch changes can affect repeatability; no identical real-world performance is implied. Profile tuning uses these known fixtures (development data); held-out validation is not included.
