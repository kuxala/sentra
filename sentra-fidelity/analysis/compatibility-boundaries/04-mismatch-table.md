# 4. Evidence-backed mismatch table

All numbers are from this run's captures on the host described in `03-environments.md`.
A = genuine target, B = stock host, C = profiled host. "Gain" is the official scorer's
percentage-point difference between B and C. Nothing is averaged into a single similarity score.

## 4.1 Scored categories — official scorer, fresh captures

### Windows target (A = genuine Windows 158.0.8127.89, headless)

| Category | A vs B (stock macOS) | A vs C (Windows profile) | Gain | Reading |
|---|---:|---:|---:|---|
| layout | 80.61% (79/98) | 82.65% (81/98) | **+2.04 pp** | 2 of 98 boxes fixed: the `<select>` box and the monospace sample box |
| text | 41.67% (5/12) | 50.00% (6/12) | **+8.33 pp** | 1 of 12 numbers fixed: monospace advance width |
| pixels | 3.57% (1/28) | 3.57% (1/28) | **0.00 pp** | every screenshot still differs |
| identity | 70.83% (17/24) | 100.00% (24/24) | **+29.17 pp** | fitted from the same baseline |
| input | 72.09% (31/43) | 67.44% (29/43) | **−4.65 pp** | the profile *breaks* one probe that stock passed |
| held-out target vs target | 100% all categories | | | measurement ceiling |

## 4.2 Scored categories — macOS target (A = genuine macOS 158.0.8127.89 CI capture)

| Category | A vs B (stock, = genuine local) | A vs C (macOS profile) | Gain |
|---|---:|---:|---:|
| layout | 98.98% (97/98) | 98.98% (97/98) | 0.00 |
| text | 100.00% (12/12) | 100.00% (12/12) | 0.00 |
| pixels | 92.86% (26/28) | 92.86% (26/28) | 0.00 |
| identity | 87.50% (21/24) | 100.00% (24/24) | +12.50 |
| input | 100.00% (40/40) | 100.00% (40/40) | 0.00 |

The only thing the macOS profile changes on a macOS host is asserting the *other* macOS build's
version strings. The two remaining layout/pixel mismatches are unaffected by it
(`layout-select` width 123 vs the reference's 127; `layout-date` screenshot diff).

## 4.3 Field-level rows that actually move (Windows target)

Flattened observations, same tolerance rules as `src/score.ts` (1 px for boxes and text
width/height, exact equality otherwise). 69 rows: 38 pass in both, 20 fail in both,
9 improve, 2 worsen.

| Category | Observation | A (Windows) | B (stock macOS) | C (Windows profile) | Verdict |
|---|---|---|---|---|---|
| identity | `userAgent` | Windows NT 10.0 | Macintosh | Windows NT 10.0 | improves (copied) |
| identity | `platform` | `Win32` | `MacIntel` | `Win32` | improves (copied) |
| identity | client hints `platform` | `Windows` | `macOS` | `Windows` | improves (copied) |
| identity | `platformVersion` | `19.0.0` | `26.6.2` | `19.0.0` | improves (copied) |
| identity | `architecture` | `x86` | `arm` | `x86` | improves (copied) |
| identity | `fullVersionList[2].version` | `158.0.8127.89` | `158.0.8127.88` | `158.0.8127.89` | improves (copied) |
| text | `monospace` width | 489.921875 | 492.140625 | 489.921875 | **improves (real)** |
| text | `monospace` height | 27 | 28 | 27 | passes in both (28 vs 27 is inside the 1 px tolerance) |
| layout | `<select>` width | 127 | 123 | 127 | **improves (real)** |
| layout | `<select>` box | w 127 | w 123 | w 127 | **improves (real)** |
| text | `Segoe UI` width | 519.21875 | 492.140625 | 489.921875 | **unchanged fail, 2.2 px farther** |
| text | `Segoe UI` height | 32 | 28 | 27 | **unchanged fail, 1 px farther** |
| input | profile-modifier `end` | 22 | 22 | 0 | **worsens** |
| input | profile-modifier `selected` | whole value | whole value | `""` | **worsens** |

Rows that never move and are still wrong (20 fail-fail rows), the informative ones:

| Observation | A | B and C | Gap |
|---|---|---|---|
| default text input width | 177 | 153 | 24 px (16%) |
| `<input type=date>` width | 116.328 | 124.328 | 8 px |
| `system-ui` text width / height | 519.219 / 32 | 517.781 / 28 | 1.4 px / 4 px |
| emoji run width | 151.547 | 111.969 | 39.6 px (26%) |
| `Helvetica` text width | 524.328 | 526.703 | 2.375 px |
| `Arial` text width / height | 524.328 / 28 | 524.328 / 28 | passes; rasterisation still differs |
| scrollbar gutter (root and div) | 0 | 0 | equal, but meaningless (see 4.5) |

## 4.4 Field-level rows that move (macOS target)

Two rows only, both identity: `platformVersion` `26.6.2 → 26.7.2` and full-version `.88 → .89`.
Both "improve" relative to the CI reference and **diverge from the actual machine**. 65 of 69
rows are pass-pass; the 2 fail-fail rows are the `<select>` width and the date screenshot.

## 4.5 Surfaces the scored suite never touches

Windows profile applied to the top document. Independent probes, same run:

| Surface | B (stock) | C (Windows profile) |
|---|---|---|
| top document | macOS | Windows |
| same-origin iframe | macOS | Windows |
| after navigation to a new document | macOS | Windows |
| cross-origin iframe | macOS | **macOS** |
| popup (`window.open`) | macOS | **macOS** |
| shared worker | macOS | **macOS** |
| service worker | macOS | **macOS** |
| dedicated worker | macOS | **UA = Windows, `navigator.platform` = `MacIntel`** |
| WebGL renderer | Apple M3 / Metal | Apple M3 / Metal |
| canvas text pixel hash | `c65fedf6` | `c65fedf6` |
| `navigator.language` / `hardwareConcurrency` / `deviceMemory` | en-GB / 8 / 16 | same |

The dedicated-worker row is the sharpest: one worker reports
`"Mozilla/5.0 (Windows NT 10.0; Win64; x64)…"` and `userAgentData.platform === "Windows"` while
`navigator.platform === "MacIntel"`. This is an internal contradiction, provable without any
target reference.

## 4.6 Keyboard and clipboard, measured

`Control+a` on this macOS build leaves `selectionStart = selectionEnd = 0` (caret moved to line
start). `Meta+a` selects the whole value. This is identical in stock and in the Windows profile.
Copy/paste dispatch follows the same split: `Control+c/v` produce no copy/paste event,
`Meta+c/v` do. The scored genuine Windows capture shows the mirror image
(`input-select-all-control` selects, `-meta` does not; `input-copy-control` pastes,
`-meta` does not). **The profile changes nothing here in either direction.**

Other platform editing semantics measured on the host (target values untested, no probe exists in
the reference):

| Chord | `beforeinput.inputType` | Outcome |
|---|---|---|
| `Control+Backspace` | `deleteContentBackward` | deletes one character |
| `Alt+Backspace` | `deleteWordBackward` | deletes one word |
| `Alt+ArrowLeft` | none | caret to word start (offset 6 from 10) |
| `Meta+ArrowLeft` | none | caret to offset 0 |

## 4.7 Scrollbars: a setting that works where the suite cannot look

| Mode | Headless root gutter | Headed root gutter | Headed div gutter |
|---|---:|---:|---:|
| no flag | 0 | 0 | 2 |
| `--disable-features=OverlayScrollbar,FluentOverlayScrollbar` | 0 | **15** | **17** |
| `--enable-features=OverlayScrollbar,FluentOverlayScrollbar` | 0 | 0 | 2 |

So the Windows profile's `classic` scrollbar setting is a real behavior change, but the scored
comparison runs headless and both sides report 0. The genuine Windows reference is headless too,
so no side of the comparison contains a scrollbar. The scored observation `0 == 0` carries no
information about the target.

## 4.8 Where the misleading part of the *score* comes from

| Mechanism | Effect | Evidence |
|---|---|---|
| Identity is copied from the baseline being scored against | 24/24 identity, +29.17 pp, indistinguishable from independent validation | `run.ts:73-77`; macOS profile asserts 26.7.2 on a 26.6.2 machine |
| Pass/fail per field hides magnitude and direction | `Segoe UI` is reported "unchanged" while moving 2.2 px farther from the target | 4.3 |
| A probe measures the harness's own choice | `input-profile-modifier` passes on stock because the harness pressed Meta, fails when the profile says Control | `run.ts:31`, `run.ts:84` |
| Input geometry counted twice | `input-copy-*` fail input *and* layout for the same 24 px default-input-width difference | 4.3 |
| Headless-only observation | scrollbar/native-control categories are zeros on both sides | 4.7 |
| One fixture per behaviour, tuned on the same fixture set | `tune.ts` selects scrollbar/font modes by these exact probes; no held-out app fixtures | `src/tune.ts:13-24` |
| `notSimulable` reasons are fixed prose, not per-cause evidence | every residual gets one of four sentences | `score.ts:28-34` |
| Patch version not enforced | asserts `.89` while running `.88` | `run.ts:48`, `score.ts:48-49` |
