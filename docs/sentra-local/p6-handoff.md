# P6 handoff

Branch `p6-fidelity` (from `p3-contract` + `main`). Results: `timings.md` "P6 fidelity".

## Contract changes needed (`packages/contracts/src/run.ts`, P3 owner)

1. `ConditionSettingRecordSchema.axis` lacks `identity`, `fonts`, `input`, `scrollbar`. The compat summary lives runner-side in `ExecutionSession.compat` (`applied`, `notApplied`, `detectable`) and is not persisted. Add the four axes, then `execution-session.ts` pushes one record per axis (with `status: "not-applied"` + `reason` for `system-ui` and worker `navigator.platform`).
2. `ClientHintsSchema` lacks `formFactors`. `compat/identity.ts` derives `["Desktop"]`/`["Mobile"]` from `mobile` (what Chrome reports). Add `formFactors: z.array(z.string())` so it is declared, hashed and not derived.
3. `ProfileFontsSchema` has no named-family aliases. `Helvetica -> Arial` and `Segoe UI -> Sentra Layout Sans` live in `compat/profiles-compat.ts` (`WINDOWS_FONT_ALIASES`) and are therefore **not covered by `resolvedHash`**. Add `familyAliases: z.array({ family, weight, localNames })` (optional), move the table into the profile. `cursive` is also absent from `genericFamilies` (Windows: Comic Sans MS); seen on held-out only, so not added.
4. `ProfileFontsSchema.genericFamilies.systemUi` cannot be applied on a macOS host (no Chrome control). Consider documenting it as Linux/Windows-host only.
5. No `identityDetectable` field exists. Not needed now: no JS getters are installed. The font aliases are page-detectable via `document.fonts`; if recorded, a `compatDetectable: string[]` on the condition record would carry it.

## Run-manager / preflight (P4 owner)

- `resolveRunProfiles` (`run/preflight.ts`) freezes `listBuiltInProfiles()` = the five originals. `windows-chrome` / `android-chrome` are returned by `getBuiltInProfile` and accepted by `assessProfile`, but a run cannot include them until the run's profile selection (`RunConfig` / hand-test `profiles`) adds requested compat profiles to the frozen set. Not added to the default list on purpose: calibration runs every accepted profile and would launch stock Chrome on every run.
- `poolHooks.onEngineStarted` scans all browser children of the runner on each start; with a second (compat) browser the first browser's PIDs are journaled again. `onEngineStopped` clears all IDs on the first stop. Make both per-browser if compat profiles enter runs.

## Other files touched outside the P6 list (minimal, flag for merge)

- `apps/runner/src/browser/local-browser.ts`: optional `channel`, `extraArgs`, `ignoreDefaultArgs` on `startLocalChromium` (needed to force stock Chrome and the scrollbar flags per launch).
- `apps/runner/src/commands/session.ts`: maps `ChannelUnavailableError` to `channel-unavailable` (3 lines).
- `apps/runner/src/public.ts`: exports the compat entry point (`contextOptionsFor`, `applyCompatToPage`, `verifyCompat`, `compatLaunchFor`, `pressKey`).
- `apps/runner/src/browser/execute-step.ts`: `press` goes through `compat/input.ts` `pressKey` (one import, one line). Re-apply after P5's merge if it conflicts.

## Operational requirements

- Never `detach()` an extra CDP session on a compat page: on Chrome 158 it resets the `navigator.platform` override (UA survives). `compat/input.ts` caches one session per page for this reason. Code added later (P5 vision healing etc.) must follow the same rule.

- Fonts: `~/Library/Fonts/SentraLayoutSans-Regular.ttf` and `-Bold.ttf` (copies of `apps/runner/src/browser/compat/fonts/`). Missing => `windows-chrome` session open answers `condition-not-applied` with the missing families.
- Stock Chrome must be installed for the runner (`channel: chrome`); otherwise `channel-unavailable`.
- Identity is pinned to Chrome 158; a different running major blocks the session (`identity claims Chrome 158...`). Auto-updated stock Chrome 159 will block `windows-chrome` until `profiles-compat.ts` is refreshed from a same-major baseline.
- `compat/scrollbar.ts` copies Playwright 1.65.1's `--disable-features` list (Chrome keeps only the last `--disable-features`; a second one re-enabled `HttpsUpgrades` in a spike). A Playwright upgrade blocks classic launches until the constant is updated.
- Pre-existing harness issue, not fixed (fidelity `profile` mode, not the runner): `run.ts` adds its own `--disable-features=...` for `scrollbarStyle` classic/overlay, which drops Playwright's disabled-feature list. Harmless for 127.0.0.1 probes; noted.
