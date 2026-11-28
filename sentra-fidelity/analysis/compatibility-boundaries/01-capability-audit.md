# 1. Capability audit: what actually changes when a profile is applied

Every row traces one profile setting to the line that applies it, then to a measurement in
`evidence/`. Nothing in this file is inferred from the profile's own JSON description.

Reference implementation: `sentra-fidelity/src/run.ts` (working tree at capture time),
`sentra-fidelity/src/score.ts`, `sentra-fidelity/profiles/{windows,macos}.json`.

## 1.1 Classification key

| Class | Meaning |
|---|---|
| **Identity override** | Changes a *reported* value only. No engine, layout or input behavior follows from it. |
| **Behavior change** | Changes what the browser actually does, visible without reading identity APIs. |
| **Asset / environment change** | Adds, removes or remaps a resource the renderer consumes (fonts, scrollbar style, touch capability). |
| **Unsupported / unverified** | Either no control exists, or a control exists but the suite cannot observe whether it did anything. |

## 1.2 Setting-by-setting

| Setting | Applied at | Class | Measured observable on this host | Verdict |
|---|---|---|---|---|
| `userAgent`, `platform`, `clientHints` | `Emulation.setUserAgentOverride` per page, `run.ts:78`; values copied verbatim from the target baseline when `useReferenceIdentity` is true (`run.ts:73-77`) | **Identity override** | document: Windows UA / `Win32` / `Windows` / `19.0.0` / `x86`; same-origin iframe and post-navigation document: same. Cross-origin iframe, popup, shared worker, service worker: **host identity unchanged**. Dedicated worker: UA and `userAgentData.platform` change, `navigator.platform` stays `MacIntel` | Applied, but only per page target. Fitted, not validated |
| `viewport`, `deviceScaleFactor` | `browser.newContext` `run.ts:59` | Environment | 1280×900 @1 identical to the capture contract default | No-op by construction |
| `touch` | `hasTouch` `run.ts:59`; probe drives real `tap()` vs `click()` `run.ts:32` | Behavior change (real input events) | `maxTouchPoints: 0` in all three environments; pointer media queries identical everywhere | Correct value, but currently indistinguishable from stock (existing overlap) |
| `scrollbarStyle` | launch flag `run.ts:40-41` | **Behavior change — headless-invisible** | Headless: gutter 0 in every mode. Headed: `--disable-features=OverlayScrollbar,FluentOverlayScrollbar` renders a 15 px classic scrollbar; no-flag and overlay-flag stay 0 (`evidence/scrollbars/scrollbars.json`) | Real, but *invisible to the scored suite*, which is headless |
| `fonts.standard/serif/sansSerif/fixed` | `Page.setFontFamilies` per page, `run.ts:79` (no font files installed) | **Asset/env change — remap only** | `sans-serif` 702.27→699.09 px; `monospace` 842.69→825.73; default/unknown family Times→Times New Roman; `system-ui`, Arial, Helvetica, Times New Roman, Courier New, Menlo unchanged; segmented emoji unchanged | Real but partial. Host-font dependent, and can move *away* from the target (see `text-segoe-ui`) |
| `modifierKey` | Not applied to the browser at all. It only chooses which key the harness presses (`run.ts:26-31`, `driveInput` at `run.ts:84`) | **Not a browser capability** | All 14 chords behave identically in stock and Windows-profile runs (`evidence/captures/*/capture.json`, `keyboard`) | Harness label, not browser behavior |
| `media.colorScheme/reducedMotion/forcedColors` | `page.emulateMedia` `run.ts:68` | Environment (user preference) | Host already prefers light / no-reduce / no-forced-colors, so the values are inert here | Correct only when the *user* setting happens to match the target |
| `useReferenceIdentity` | Copies UA/platform/client-hints from the scored baseline | **Fitting** | macOS profile on a macOS 26.6.2 host reports `platformVersion 26.7.2` and Chrome `158.0.8127.89` — the CI runner's values, not this machine's (`26.6.2`, `.88`) | Circular: identity is scored against the reference it was copied from |

## 1.3 What the profile cannot reach at all

These are absent from the profile schema, not merely unapplied:

- **Keyboard/editing bindings.** Chromium's platform editing behavior. Measured: on this macOS
  build `Control+a` moves the caret to offset 0 (line start), `Meta+a` selects all,
  `Control+Backspace` emits `deleteContentBackward`, `Alt+Backspace` emits `deleteWordBackward`.
  None of these change under the Windows profile.
- **Clipboard.** `Control+c/v` dispatch no copy/paste command on macOS; `Meta+c/v` do.
  Unchanged by the profile.
- **Native control internals.** Default `<input type=text>` width (177 vs 153 px), `<input type=date>`
  width (116.33 vs 124.33 px), date picker rendering, segmented control painting.
  Unchanged by the profile.
- **Text rasterization.** Canvas text hash is byte-identical under the profile
  (`graphics.textHash` = `c65fedf6` in all three runs).
- **GPU/graphics stack.** WebGL reports `ANGLE (Apple, ANGLE Metal Renderer: Apple M3)` and
  WebGPU is present in all three runs. Unchanged by the profile.
- **Emoji font.** No profile field touches emoji; `system-ui` emoji widths are identical.
- **Locale, timezone, CPU/memory hints.** `navigator.language` = `en-GB`,
  `hardwareConcurrency` = 8, `deviceMemory` = 16, unchanged. There is no profile field for them.
- **OS integration outside the renderer.** High-contrast/forced-colors at the OS layer, system
  font smoothing, display scale, native dialogs, permission prompts, PDF viewer, print.
- **Headed behavior.** The whole suite launches `headless: true` (`run.ts:42`); the scrollbar
  measurement above shows why that matters.

## 1.4 Implementation gaps that are property of the *harness*, not the OS

1. Overrides are per **page target** (`context.newCDPSession(page)`, `run.ts:69`). Any new target
   — popup, `target=_blank`, cross-origin frame, shared worker, service worker — is untouched.
2. `Page.setFontFamilies` is per page too, so the same targets keep host fonts.
3. The scored probes never create those targets, so the suite reports 100% identity while an
   application under test would see a different platform in a popup or worker.
4. Two scored input probes (`input-copy-*`) also fail **layout** for `#source`/`#destination`
   because the default input width differs; the input-category failure and the geometry failure
   are the same host fact counted twice.

## 1.5 Distinguishing reported identity from reproduced behavior

| Claim | Evidence status |
|---|---|
| "Reports `Win32` / Windows client hints" | Measured true in the main document and same-origin frames |
| "Behaves like Windows for keyboard, clipboard, native controls" | Measured false |
| "Renders with the same fonts" | Measured partial: named host fonts unchanged; generic families remapped; target fonts absent |
| "Renders the same pixels" | Measured false: 1/28 screenshots within the frozen noise cutoff |
| "Consistent platform across frames, popups, workers" | Measured false: 4 of 8 surfaces report the host unchanged, 1 more reports it partially |
