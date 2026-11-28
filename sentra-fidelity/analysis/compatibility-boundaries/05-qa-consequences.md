# 5. QA consequences

**Seeded.** No application is under test in this analysis. Every "assertion" below is a one-line
fixture check derived from the measurements, not an application defect. Keep these examples out of
bug counts.

## 5.1 False confidence — the profile is green while the target behaviour is not reproduced

### F1. Identity green, behaviour red (same run)

| Seeded check | Stock macOS | Windows profile | Genuine Windows |
|---|---|---|---|
| `navigator.platform === "Win32"` | fail | **pass** | pass |
| `navigator.userAgentData.platform === "Windows"` | fail | **pass** | pass |
| `Ctrl+A` selects the input value | fail | **fail** | pass |
| `Ctrl+C` / `Ctrl+V` copies and pastes | fail | **fail** | pass |
| default `<input>` box width is 177 px | fail | **fail** | pass |

Reproduce: `evidence/official-suite28/score-windows-profile/report.json`
(`identity: 24/24`, `input: 29/43`). Any report that shows "identity 100%" next to "input 67%"
is showing that strings were copied, not that input behaviour was reproduced.

### F2. A scrollbar assertion the scored suite cannot fail

Seeded check: `document.documentElement.clientWidth === window.innerWidth` (i.e. "no scrollbar
gutter").

| Environment | Result |
|---|---|
| Headless, any flag (what the suite scores) | **pass** (gutter 0) |
| Headed, macOS default/overlay | pass (gutter 0) |
| Headed, `--disable-features=OverlayScrollbar,…` (the Windows profile's setting) | **fail** (gutter 15) |

Reproduce: `evidence/scrollbars/scrollbars.json`. The scored probes `layout-scrollbar` and
`layout-root-scrollbar` report `0` on both sides and therefore pass trivially. A layout bug that
only exists when a 15 px classic scrollbar is present — a horizontal-overflow class of bug — is
invisible to the entire comparison.

### F3. Version assertions that are true only in the report

On this 26.6.2 host the macOS profile reports `platformVersion 26.7.2` and Chrome
`158.0.8127.89`, while the binary is `158.0.8127.88`. A feature gate keyed on OS build or patch
version takes the asserted branch, not the real one, and the profile scores 24/24 for doing it.
Reproduce: `evidence/isolation/isolation.json` (`stock-and-windows-interleaved`),
`evidence/official-suite28/score-macos-profile/report.json`.

## 5.2 False alarms — the profile fails where the genuine target passes

### FA1. Select-all and copy by Control

| Probe | Genuine Windows | Stock macOS | Windows profile on macOS |
|---|---|---|---|
| `input-select-all-control` (Ctrl+A) | pass | fail | **fail** |
| `input-copy-control` (Ctrl+C/V) | pass | fail | **fail** |
| `input-select-all-meta` | fail | pass | pass |
| `input-copy-meta` | fail | pass | pass |

Running the Windows profile produces a red input category. If that is reported as "Windows
select-all is broken", it is a false alarm: the host never implemented the Windows chord and the
profile does not add it. The PRD already requires such a result to be labelled
*profile-specific*; this is the concrete case that rule exists for.

### FA2. The profile creates a failure that stock did not have

`input-profile-modifier` passes on stock macOS (the harness presses Meta) and fails under the
Windows profile (the harness presses Control, which on macOS moves the caret to offset 0). That is
the only reason the input category drops 4.65 pp. Genuine Windows passes. So the profile is
penalised for being *more explicit* about the target keyboard convention while the browser still
does not implement it.

Reproduce: `evidence/official-suite28/score-windows-profile/report.json`, field
`input-profile-modifier.{end,selected}`; independent confirmation in
`evidence/captures/*/capture.json` → `keyboard.chords.Control+a`.

### FA3. A font that is not the font

An app that legitimately requests `font-family: "Segoe UI"` (very common in Windows-first
design systems) renders *serif* under the Windows profile on macOS, because the missing family
falls back to the profile's `standard` font (Times New Roman). The text becomes 5.6% narrower than
the genuine target and 0.45% narrower than stock — a width-only tolerance would call it "closer",
and a screenshot check calls it "different", but both descriptions hide the real error: wrong
typeface class. A reviewer seeing "Segoe UI: still failing" is likely to blame the app's CSS.

## 5.3 Useful approximation — a target difference actually reproduced

| Observation | Genuine Windows | macOS stock | macOS + Windows profile | Mechanism |
|---|---|---|---|---|
| `monospace` text width / height | 489.921875 / 27 | 492.140625 / 28 | **489.921875 / 27** | `fixed: Courier New`; the same font file metrics on both OSes (height was already inside the 1 px tolerance) |
| `<select>` intrinsic width / box | 127 | 123 | **127** | `sansSerif: Arial` changes the face the UA sheet actually resolves to |
| default/unknown family | Times New Roman | Times | **Times New Roman** | `standard: Times New Roman` matches the Windows default |

These are real: they change what the renderer draws, not what it claims. They are also narrow —
three observations out of 69 — and they are host-font dependencies, not platform emulation.

## 5.4 Existing overlap — stock testing already gives the same answer

38 of 69 field rows pass in both stock and profiled runs. The rows that are structurally
insensitive to platform:

| Observation group | Why it carries no signal |
|---|---|
| `(hover: hover)`, `(pointer: fine)`, `(any-hover)`, `(any-pointer)` | identical on every desktop Chromium; the "pointer" axis of the profile is untested |
| `prefers-color-scheme: light`, `prefers-reduced-motion`, `forced-colors` | host already resolves to the values the profile asserts |
| `identity-touch` (0 touch points) | both profiles declare `touch: false`, targets have no touch |
| `<button>`, `<checkbox>`, `<radio>`, `<range>` geometry | identical metrics across the three environments |
| `Arial` text width/height | Arial is installed on macOS and Windows with the same advance widths |
| `layout-root-scrollbar`, `layout-scrollbar` gutter | 0 everywhere, including the headless reference |

Consequence: a "84% layout" or "100% input" result is mostly measuring the suite's insensitivity.
It is not evidence that the host resembles the target app's environment.

## 5.5 Process consequence

A profile run adds executions but not evidence, unless each result is labelled by the surface it
actually exercised. In this suite the label would be:

- **exercised on the main document only** (identity strings, generic font metrics, the `<select>`),
- **not exercised at all** (keyboard, clipboard, native control internals, scrollbars, GPU,
  emoji, workers, frames, popups, locale),
- **exercised but contradicted by another surface** (identity in a dedicated worker).

Only the first group can become a finding about the target platform. The second must be Blocked,
not "not simulable residual". The third is an infrastructure defect and must be reported as one.
