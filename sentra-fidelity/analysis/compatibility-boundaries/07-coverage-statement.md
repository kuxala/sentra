# 7. Coverage statement

Scope of these statements, which must travel with every number below:

> macOS 26.6.2 (25G83), arm64 (Apple M3), Google Chrome 158.0.8127.88, headless, 1280×900 @1,
> 28 static offline fixtures, compared against headless genuine captures of Windows `10.0.26100`
> x64 and macOS 26.7.2 arm64 at Chrome 158.0.8127.89.

## 7.1 Status per behaviour (PRD vocabulary)

| Behaviour | Status | Basis |
|---|---|---|
| `monospace` advance width | **Reference-validated** (within 1 px) | 489.921875 both sides; ink height 27/27 was already inside tolerance before the profile |
| `<select>` intrinsic width | **Reference-validated** (within 1 px) | 127 both sides |
| Default/unknown font family name and metrics | **Reference-validated** at family level | Times New Roman both sides |
| UA / platform / client-hint strings (main document, same-origin frame, after navigation) | **Applied but unvalidated** | copied from the scored reference; 24/24 by construction |
| UA / client hints in popup, cross-origin frame, shared worker, service worker | **Unsupported** | host identity measured |
| `navigator.platform` in dedicated worker | **Unsupported** | `MacIntel` while UA is Windows |
| Keyboard/editing bindings | **Unsupported** | 14 chords unchanged; Ctrl+A = caret to line start |
| Clipboard behaviour | **Unsupported** | Ctrl+C/V dispatch nothing |
| Native control internals (default input width, date widget, file button) | **Unsupported** | 177 vs 153 px; 116.33 vs 124.33 px unchanged |
| Scrollbar style | **Applied but unvalidated** | flag works headed (15 px); suite and reference are headless, both report 0 |
| Emoji font | **Unsupported** | 111.97 vs 151.55 px |
| Text rasterisation / AA | **Unsupported** | canvas hash identical under both profiles; pixels 1/28 |
| GPU / WebGL / WebGPU | **Unsupported** | Apple M3 Metal in every run |
| Locale, timezone, screen, hardware hints | **Unsupported (no field exists)** | `en-GB`, 8 cores, 16 GB, 1280×900 unchanged |
| Touch capability | **Applied but unvalidated** | all environments report 0 touch points |
| Colour scheme / motion / forced colours | **Applied but unvalidated** | host already matches; prefers user setting, not OS identity |
| Headed rendering, DPI ≠ 1, other browsers/devices | **Untestable with current resources** | no genuine capture exists |

## 7.2 What the team can safely present

1. **Narrow, measured wins.** A configuration-only Windows profile, on the tuple above,
   moved two scored observations from fail to pass within 1 px: monospace advance width and the
   `<select>` box (monospace ink height was already inside tolerance). Those results are due to
   host font substitution, not to emulating Windows.
2. **A precise description of identity.** Identity values are asserted on the main document,
   same-origin frames and across same-page navigation, and are copied from the reference capture.
   They are *not* consistent in popups, cross-origin frames, shared workers or service workers,
   and only partially in dedicated workers.
3. **A precise description of the non-gains.** Pixels do not improve (1/28 both before and after).
   Keyboard, clipboard, native control internals, GPU, emoji and locale are unchanged. One input
   probe regresses from pass to fail purely because the profile declares the target's modifier.
4. **The scrollbar caveat.** Classic scrollbars are a real, working change in headed Chrome
   (15 px) but are invisible to the headless suite and to the headless target reference.
5. **Host dependence.** On a macOS host the macOS profile changes nothing except version strings,
   and those strings diverge from the actual machine. This is the cleanest demonstration that the
   mechanism is identity assertion, not platform reproduction.

## 7.3 What must not be claimed

- Any "Windows-like" / "macOS-like" percentage, or an overall OS-similarity score.
- That 100% identity validates platform behaviour. It validates string copying.
- That 82.65% layout or 50% text predicts fidelity for a real application. These are 98 boxes and
  12 numbers from 28 fixtures, fitted on the same fixtures used for tuning.
- That headed desktop behaviour is covered.
- That fonts match. Segoe UI, Consolas and Segoe UI Emoji are absent; unknown families fall back
  to a serif.
- That keyboard, clipboard, native controls, GPU output or emoji are covered.
- Anything about Safari/WebKit, Firefox, Android, iOS, real touch hardware or DPI scaling.

## 7.4 What can we trust?

Only claims of this shape, on this tuple, with the raw capture attached:

- **Trust the negative results.** Fonts, keyboard, clipboard, native controls, GPU, emoji and
  pixels are measurably not reproduced. The evidence is direct and does not depend on the target
  reference being perfect.
- **Trust the three positive metric matches** (monospace text, `<select>` width, default family) as
  *fixture-level* observations that a font substitution reached the renderer.
- **Trust the surface inconsistency result.** A popup or a shared worker in a profiled context
  reports the host platform. That is measured, reproducible, and independent of any target.
- **Trust the implementation reading**: controls are applied per page target and `modifierKey`
  never reaches the browser.
- **Do not trust any identity percentage, the profile-gain column, per-field pass/fail direction,
  or the `notSimulable` explanations** as evidence about the target OS.

## 7.5 What must still run on a genuine target environment?

- **Anything that gates on behaviour rather than strings**: keyboard shortcuts and text editing,
  clipboard, focus and pointer semantics, native form controls and their pickers, scrollbar
  geometry and any layout that depends on it, emoji and text rasterisation, GPU/WebGL output,
  locale/timezone-dependent formatting, accessibility behaviour, print/PDF.
- **Anything an application opens outside its main document**: popups, new tabs, cross-origin
  frames, shared/service workers — the profile does not reach them.
- **Any headed validation**, including scrollbar and native-control geometry, which no capture in
  this repository currently contains on either side.
- **Any finding that would be reported as a target-platform bug.** The PRD rule stands: a failure
  seen only under a profile is profile-specific until reproduced on the genuine platform.

## 7.6 What single change is most worth building next?

**Make profile application target-scoped and fail closed, and stop scoring fitted identity as
fidelity.** Concretely, one change to the runner/profile layer: apply the profile to every browsing
context Chromium exposes (auto-attach to new pages, OOPIFs and workers), then run a preflight that
enumerates the surfaces the profile promises; if any reachable surface disagrees, mark the
execution **Blocked** and report the exact surface, instead of scoring the run and printing
"identity 100%".

Why this one:

- It fixes the *class* of misleading result. Every false-confidence example in section 5 is a
  variant of "the scored surface is not the surface the application uses".
- It makes the honest gaps explicit — the PRD already requires unsupported surfaces to be recorded
  as gaps, and the current suite records none of them.
- It is cheap, needs no fonts, no Windows machine and no browser fork.
- It is a prerequisite for every other improvement: without it, better fonts or a headed capture
  still get scored against a reference while four surfaces quietly report the host.

It is **not** a Chromium C++ change. No measurement here identifies a missing Chromium behaviour;
the gaps are assets, OS widgets, OS keybinding tables, GPU and per-target override plumbing, and the
last one is addressable from the automation layer. A native change should be considered only if
auto-attach demonstrably cannot reach a surface the product promises.
