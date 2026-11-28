# 2. Independent probes

These probes are new files under this directory. They do not read, modify or reuse
`sentra-fidelity/probes/`, `sentra-fidelity/src/` fixtures, or the sibling
`sentra-fidelity/detection-benchmark/` evaluation cases. The sibling benchmark was not opened
or executed.

## 2.1 Probe inventory

| File | Measures | Why the scored suite cannot answer it |
|---|---|---|
| `probes/surfaces.html` (+ `surface-child.html`, `sw.js`) | UA, `navigator.platform`, `userAgentData.platform`, touch, hardware hints in: top document, same-origin iframe, cross-origin iframe, dedicated worker, shared worker, service worker, popup, and after same-document navigation | The 28-probe suite only ever measures the top document |
| `probes/fonts.html` | Canvas and span metrics for generic families, named families and a deliberately missing family; emoji advance widths; `document.fonts.check`; 220 px wrapping | The suite measures 6 families at one size and does not test the fallback chain |
| `probes/controls.html` | 17 native controls (box, padding, computed font, appearance), scrollbar gutter, `::-webkit-scrollbar` computed style, DPR | The suite measures 6 controls and no scrollbar pseudo-element |
| `probes/keyboard.html` | 14 chords: selection/`beforeinput.inputType`/copy-cut-paste event dispatch | The suite has 4 select-all/copy probes, all using the same two chords |
| `probes/graphics.html` | Canvas 2D text/gradient pixel hashes, WebGL2 vendor/renderer/limits/extensions, WebGPU presence | Absent from the suite |

All probes are static, offline, same-origin (except the deliberate cross-origin iframe), and
return one JSON object from `window.__probe()`. Keyboard results come from
`window.__reset()` → real Playwright key press → `window.__read()`.

## 2.2 Safety choices

- Copy/cut/paste handlers call `preventDefault()` and record **only the event type**. No
  clipboard content is read, written or logged, so the developer's system clipboard is not
  modified by these probes.
  (The scored `input-copy-*` probes do use the real clipboard: they select a sentinel and press
  the chord, which writes that sentinel to the host clipboard. That is existing behaviour, noted
  here so it is not mistaken for a property of this analysis.)
- Key presses go through Playwright/CDP input dispatch, not the OS. No OS shortcut (Mission
  Control, desktop switch) is triggered, and no system setting is changed.
- The headed scrollbar run opens three Chrome windows sequentially for a few seconds and closes
  them; it changes no preference. Screenshots are kept in `evidence/scrollbars/screenshots/`.
- No fonts, extensions, certificates, network services or browser flags are installed
  persistently.

## 2.3 Determinism and controls

Every capture uses viewport 1280×900, DPR 1, animations and caret disabled, `document.fonts.ready`
plus two animation frames before reading, and one fresh page per probe. The only variable between
the three profile captures is the profile application itself (same Chrome binary, same host,
same probe files, sequential runs).

Replication check against the scored suite (different fixtures, same host):

| Observation | Scored suite | Independent probe |
|---|---|---|
| Stock macOS `<input type=date>` width | `124.328125` | `124.328125` |
| Select intrinsic width shift under Windows profile | `123 → 127` | `53 → 57` (different markup, same +4 px shift) |
| `Control+a` caret in a text field on macOS | `start 0, end 0` | `start 0, end 0` |
| Unknown-font fallback under Windows profile | Times → Times New Roman | Times → Times New Roman |

The replication is behavioural, not byte-identical: the independent probes use different markup
and sample strings by design.

## 2.4 Reproduction commands

Run from `sentra-fidelity/` (paths are relative to it):

```sh
A=analysis/compatibility-boundaries

# 1. Three environments, independent probes (stock, Windows profile, macOS profile)
npx tsx $A/harness/capture.ts --mode stock \
  --out $A/evidence/captures/stock-macos
npx tsx $A/harness/capture.ts --mode windows \
  --reference reference-baselines/windows/158.0.8127.89 \
  --out $A/evidence/captures/windows-profile-on-macos
npx tsx $A/harness/capture.ts --mode macos \
  --reference reference-baselines/macos/158.0.8127.89 \
  --out $A/evidence/captures/macos-profile-on-macos

# 2. Isolation, cross-profile interleaving, launch-flag observability
npx tsx $A/harness/isolation.ts --out $A/evidence/isolation

# 3. Scrollbars headless vs headed (omit --headless-only to also run headed)
npx tsx $A/harness/scrollbars.ts --out $A/evidence/scrollbars

# 4. Build the A/B/C tables from the captures and the genuine references
npx tsx $A/harness/compare.ts
```

Scored-suite captures used by section 4 (these write a `.last-profile`/`.last-real` marker in
`sentra-fidelity/`; the previous marker contents were saved and restored after the run):

```sh
OUT=$PWD/analysis/compatibility-boundaries/evidence/official-suite28
npx tsx src/run.ts --real --out $OUT/stock-macos
npx tsx src/run.ts --profile windows --out $OUT/windows-profile-macos
npx tsx src/run.ts --profile macos  --out $OUT/macos-profile-macos

npx tsx src/score.ts --run $OUT/windows-profile-macos \
  --baseline reference-baselines/windows/158.0.8127.89 \
  --unprofiled $OUT/stock-macos \
  --ceiling reference-ceilings/windows/158.0.8127.89 \
  --out $OUT/score-windows-profile

npx tsx src/score.ts --run $OUT/macos-profile-macos \
  --baseline reference-baselines/macos/158.0.8127.89 \
  --unprofiled $OUT/stock-macos \
  --ceiling reference-ceilings/macos/158.0.8127.89 \
  --out $OUT/score-macos-profile
```

Type check for the analysis harness only:

```sh
npx tsc --noEmit -p analysis/compatibility-boundaries/harness/tsconfig.json
```

## 2.5 Raw output map

| Path | Content |
|---|---|
| `evidence/captures/stock-macos/capture.json` + `screenshots/` | Environment B, independent probes |
| `evidence/captures/windows-profile-on-macos/` | Environment C for the Windows target |
| `evidence/captures/macos-profile-on-macos/` | Environment C for the macOS target |
| `evidence/isolation/isolation.json` | Interleaved stock/profiled contexts, unapplied page, two profiles in one process, flag comparison |
| `evidence/scrollbars/scrollbars.json` + `screenshots/` | Headless and headed gutter measurements per flag |
| `evidence/official-suite28/*` | Fresh 28-probe captures and the official scorer output |
| `evidence/tables/three-way.json` | Flattened A/B/C rows with pass/fail per environment |

Raw capture hashes (SHA-256) are recorded in `03-environments.md`.

## 2.6 Untested, deliberately

- A headed **Windows** or **Linux** capture of these probes. No such machine is available, and
  the existing genuine references are headless. Results requiring it are marked untested.
- Real touch hardware, DPI scaling other than 1, Safari/Firefox, Android/iOS.
- Accessibility APIs, screen readers, native dialogs, print, PDF.
- System font smoothing on non-Apple displays.
