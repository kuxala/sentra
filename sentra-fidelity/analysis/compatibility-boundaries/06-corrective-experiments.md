# 6. Corrective experiments, ranked

## 6.1 Layer attribution: measured causes vs hypotheses

No Chromium source was inspected in this analysis. Layer attribution below is inferred from
measured behaviour and from the pattern of what does and does not move when a setting is applied;
rows marked hypothesis should be confirmed by source inspection before any native change.

| Mismatch | Measured fact | Responsible layer | Confidence |
|---|---|---|---|
| `Segoe UI` renders serif under the Windows profile | unknown family falls back to `standard`; width 492.14 → 489.92, height 28 → 27; genuine target 519.22 / 32 | **Fonts / assets** (family absent; only a generic remap was applied) | Behaviour measured; the "standard font is the fallback" mechanism is a hypothesis (not source-inspected) |
| generic families move (sans-serif 702.27→699.09, monospace 842.69→825.73) | direct measurement | **Fonts / assets** (host font substitution) | High |
| `<select>` width 123 → 127 matches target | direct measurement; computed `font-family` string does **not** change | **Fonts / asset remap** reaching the UA-sheet face | High |
| default input width 177 vs 153, date width 116.33 vs 124.33 unaffected | direct measurement | **Chromium platform integration** (UA stylesheet / native widget metrics), not fonts | Medium: the cause is inferred from "font override does not move it" |
| `Ctrl+A` moves the caret instead of selecting | direct measurement, 14 chords | **Chromium platform integration** (per-OS editing-behaviour tables) | Behaviour high; the specific code table is a hypothesis |
| `Ctrl+Backspace` = delete char, `Alt+Backspace` = delete word | direct measurement | same layer | Medium (no genuine target value available) |
| popup, cross-origin frame, shared/service worker keep host identity | direct measurement | **Automation / profile application** (`context.newCDPSession(page)` is per page, `run.ts:69`) | High |
| dedicated worker: UA overridden, `navigator.platform` not | direct measurement | **Automation / profile application** + Chromium override propagation | High on effect, medium on mechanism |
| scrollbar flag does nothing headless, 15 px classic headed | direct measurement | **Chromium flag surface + headless compositor** | High |
| canvas text hash and WebGL renderer unchanged | direct measurement | **Host OS / graphics stack** | High |
| `platformVersion 26.7.2` on a 26.6.2 machine | direct measurement | **Profile configuration** (`useReferenceIdentity` copies the reference) | High |
| locale, timezone, hardware hints unchanged | direct measurement | **Profile configuration** (no field exists) | High |

## 6.2 Ranked experiments

### E1. Apply profile controls to every target, then verify per surface (highest value)

- **Layer:** automation / profile configuration.
- **Why first:** it removes the class of misleading result rather than one metric. Today four of
  seven identity surfaces silently report the host, and nothing in the report says so.
- **Smallest confirming experiment:** in the independent harness, subscribe to
  `browser.on('targetcreated')` (or `Target.setAutoAttach`) and re-apply
  `Emulation.setUserAgentOverride` / `Page.setFontFamilies` to each new page, OOPIF and worker;
  re-run `probes/surfaces.html`; compare the per-surface table before/after.
- **Expected signal:** popups, cross-origin frames and workers move from host identity to profile
  identity. If `navigator.platform` inside a dedicated worker still reports `MacIntel`, that
  residual is a genuine engine limitation and must be declared as an unsupported surface.
- **Falsified if:** auto-attach also fails for popups/frames, meaning the limitation is in
  Chromium's override model rather than in the harness.
- **Cost:** hours, no new dependencies.
- **Also required:** a preflight that *fails closed* — if a profile promises identity and any
  reachable surface disagrees, the execution is Blocked, not scored.

### E2. Stop scoring fitted identity as fidelity

- **Layer:** measurement / scoring.
- **Why:** identity contributes +29.17 pp (Windows target) and +12.50 pp (macOS target) purely by
  copying the reference. It is the largest single number in the report and the least informative.
- **Smallest confirming experiment:** exclude identity from the profile-gain column, or tag it
  `applied, unvalidated`, and re-render the existing `report.json`. The remaining printed gain is
  layout +2.04 pp and text +8.33 pp, input −4.65 pp.
- **Independent check already available:** score the local macOS capture against the *other*
  macOS build (`.89` / 26.7.2). Three identity fields differ, nothing behavioural. That is what
  "identity without behaviour" looks like.
- **Falsified if:** identity is shown to gate a real behaviour the suite exercises. None of the 28
  probes does.

### E3. Font assets: metric-compatible substitution for the missing families

- **Layer:** fonts / assets.
- **Why:** the only text gain that exists is a font-metric gain (Courier New). The largest text
  error is the absent Segoe UI. A metric-compatible open font (e.g. Selawik, MIT-licensed, designed
  as a Segoe UI metric match) is the smallest legal substitute; note that metric compatibility has
  to be *measured*, not assumed.
- **Smallest confirming experiment:** install Selawik on the execution host, map `Segoe UI` →
  Selawik, re-run only `text-segoe-ui` and compare width/height against the genuine Windows
  reference (519.21875 / 32). Current profile: 489.921875 / 27.
- **Expected signal:** if width lands within ~1 px and height within ~1 px, font availability — not
  generic remapping — is the dominant text lever. If it lands at 492/28 again, the problem is not
  the file.
- **Falsified if:** the substituted font's advances differ materially; then per-target font
  provisioning has to be validated per family.
- **Do not:** redistribute proprietary Segoe UI/Helvetica files.

### E4. Headed capture path for scrollbars and native controls

- **Layer:** automation + Chromium flag surface.
- **Why:** the whole comparison is headless, so scrollbar and native-control observations are
  structurally blind. The classical setting *does* work headed (15 px), so this is a measurement
  gap, not a missing capability.
- **Smallest confirming experiment:** one headed run of the 28 probes on macOS (already possible;
  `harness/scrollbars.ts` does a 3-flag version) plus **one** headed Windows capture of the same
  three probes. Without the second half no target value exists and the experiment cannot conclude.
- **Expected signal:** either the classic flag matches the headed Windows gutter/geometry, or it
  does not and "native controls" stays explicitly unsupported.
- **Cost:** requires one Windows machine for minutes; no new code beyond the existing scripts.

### E5. Add the missing preference/environment fields, with declared target values

- **Layer:** profile configuration.
- **Why:** locale, timezone, screen size and hardware hints are unreachable today (no schema
  field), and `media.*` is a *user preference* being asserted as if it were OS identity. A Windows
  user can be in dark mode; the profile cannot express that and currently forces light.
- **Smallest confirming experiment:** add `locale`, `timezone`, `screen`; apply them via the
  existing context options / CDP; extend `surfaces.html` to print
  `Intl.DateTimeFormat().resolvedOptions().locale`, `Intl.DateTimeFormat().resolvedOptions().timeZone`,
  `screen.width/height`. Capture once on the target to obtain the values, then compare.
- **Expected signal:** locale/timezone reproduce exactly and cheaply (they are pure renderer
  settings); screen and hardware hints do not.
- **Falsified if:** the target's locale is not a property of the OS but of the user profile, in
  which case the profile must declare *which* user it approximates.

### E6. Native Chromium change — recommended against, with one named candidate

No measurement here identifies a *missing Chromium behaviour* that a patch would supply. The gaps
are: absent font files, OS widgets, OS keybinding tables, and the host GPU. A Chromium build cannot
supply Windows' Segoe UI, Windows' native date widget or a Metal-to-D3D translation, and making the
macOS build accept Windows editing chords globally would break real macOS users — it is a
per-profile fork, not a bug fix.

The only defensible native candidate would be to make the DevTools emulation overrides
(`Emulation.setUserAgentOverride`, font families) apply uniformly to every target type, including
worker `navigator.platform`. That is worth doing **only if E1 shows auto-attach cannot close the
gap**; the automation layer is cheaper and reversible, so it must be exhausted first.

Explicitly rejected: "rewrite rendering", "ship a custom Chromium to emulate another OS", "add more
profile candidates tuned on the same 28 fixtures" (`tune.ts` already does a finite search on the
scoring set; more candidates add overfitting, not evidence).

## 6.3 Sequencing

1. E1 (preflight, fail closed) — prevents the false-confidence class.
2. E2 (identity labelled, not scored as fidelity) — removes the largest misleading number.
3. E4 (headed scrollbar/native) — converts a blind category into either evidence or a declared gap.
4. E3 (font assets) — the only credible way to move text fidelity.
5. E5 (locale/timezone/screen) — cheap, but needs target values first.
6. E6 — only if E1 fails.
