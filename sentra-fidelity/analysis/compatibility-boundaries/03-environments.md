# 3. Environments, provenance and what actually counts as "genuine"

## 3.1 The three columns

| Column | This run |
|---|---|
| **A. Genuine target** | Windows: existing CI reference `reference-baselines/windows/158.0.8127.89`, held-out ceiling `reference-ceilings/windows/158.0.8127.89`. macOS: existing CI reference `reference-baselines/macos/158.0.8127.89` **and** this machine, which is itself a genuine macOS host |
| **B. Stock browser on the execution host** | Local Chrome 158.0.8127.88, no profile, no flags |
| **C. Profiled browser on that host** | Same Chrome binary, `profiles/<target>.json` applied through the production code path (`src/run.ts`) plus the independent harness that mirrors it |

Because the execution host is macOS, for the **macOS target** A and B coincide. That is not a
weakness of the run; it is the cleanest possible demonstration of what a macOS profile can and
cannot add on a macOS host. For the **Windows target** A is remote and headless.

## 3.2 Exact recorded environments

| | Windows reference | macOS reference | Local stock | Local profiled |
|---|---|---|---|---|
| OS (recorded) | `windows 10.0.26100` | `macos 25.6.0` (Darwin kernel) | `macos 25.6.0`, product 26.6.2 (25G83) | same host |
| Architecture | `x64` | `arm64` | `arm64` (Apple M3) | `arm64` |
| Chrome | `158.0.8127.89` | `158.0.8127.89` | `158.0.8127.88` | `158.0.8127.88` |
| Headless | yes | yes | yes | yes |
| `navigator.userAgentData.platformVersion` | `19.0.0` (Windows 11-era) | `26.7.2` | `26.6.2` | asserted `19.0.0` / `26.7.2` |
| Capture contract | `fidelity-v3-visible-text-geometry` | same | same | same |
| Suite hash | `9825ae106fc5…` | same | same | same |
| Harness hash | `3b7506ac1253…` (CI) | same | `adb98097206e…` (local working tree) | same |
| Source revision | `f8376103a380…` | same | `70a50f9942af…` | same |

Reference provenance: GitHub Actions run
`https://github.com/takoshonia/Breakpoint/actions/runs/46160514893`, capture/scoring commit
`f8376103a380cd05a746fb64211b2884c55fe4b5`, byte-for-byte artifact copies verified by
`reference-baselines/SHA256SUMS` and `reference-baselines/provenance.json`. Frozen calibration
`calibration.json` SHA-256 `83592e1580e2d81f131e0a1f514ecc0d1b735784f973a2980b5a1c362dd4495e`.

Local capture hashes:

```
ce9fbcbf257f9ecc5f5bd26efb979ef64749af0eb010be4b50cda472038dbcee  evidence/captures/stock-macos/capture.json
fa06372dca5cd73ca9719e0d74ef39f810008a986c6e7f27038d145154181fbd  evidence/captures/windows-profile-on-macos/capture.json
bd4748dbff09a8e2d64ad268016d1b111761bf7cc11b756ad102ac62277be968  evidence/captures/macos-profile-on-macos/capture.json
37c7cf62bd9a412bfda5c3ca2a97ce6e85a62893dcf5375b9d36ccc7e4dc7847  evidence/isolation/isolation.json
a206d3a89eadc2d7cab927eed32fce288b4b5fc9a6ea50d10607521d91d2f083  evidence/scrollbars/scrollbars.json
bef963eadf8b845d23d2bbb8b9b2ccef644d0c90daf79eb7a53770c6dec09481  evidence/tables/three-way.json
904e6cb16c194ec299da6bf8e4352eafe86e4d2525c5dd45c556aae282b2042b  evidence/official-suite28/stock-macos/run.json
0c9f9fef724b1587ddb61b6c7c616af0f81f7e6c177d29cf9d46f413b7c2ccd6  evidence/official-suite28/windows-profile-macos/run.json
0f6898f75883222d190fa549cbad9cced062292767d431bebf670b8857dbe85d  evidence/official-suite28/macos-profile-macos/run.json
```

## 3.3 Font inventory of the execution host (measured, not assumed)

Installed and resolving: Arial, Helvetica, Times, Times New Roman, Courier New, Menlo,
Apple Color Emoji.

Absent: Segoe UI, Consolas, Segoe UI Emoji, Noto Color Emoji
(`/System/Library/Fonts/Supplemental/Segoe UI.ttf` does not exist; canvas metrics for the names
match the fallback, not a distinct face).

Caveat that matters for scoring: `document.fonts.check("32px 'Segoe UI'")` returns **true** even
for `__sentra_missing_font__`. It is a load-state query, not an installed-font query. The
project's PRD asks profiles to "verify required assets"; this API cannot do that.

## 3.4 How "genuine" the genuine columns are

- Both remote references are **headless CI captures**. They are genuine *for headless Chrome on
  that OS image*, and the capture contract says so. They are **not** a user desktop:
  - Windows `10.0.26100` is a Windows Server / 11-era image with default DPI, no user-installed
    fonts, no ClearType personalisation, no display scaling.
  - macOS `26.7.2` is a different patch level from this machine (`26.6.2`). Measured effect:
    identity-only (3 fields), all layout/text/input observations agree; one pixel-level
    difference on `layout-date` and one >1 px `layout-select` width difference remain.
- Native controls, scrollbars and keyboard bindings are **not observable** in a headless
  reference at all: the reference itself reports scrollbar gutter 0.
- Therefore, for those behaviours, no genuine reference exists in this repository. Statements
  about them are labelled hypothesis or internal inconsistency, never target divergence.

## 3.5 Chrome patch rule

`src/run.ts:48` and `src/score.ts:48-49` enforce the **major** version only. A profile may
therefore assert `158.0.8127.89` (full version list) while running `158.0.8127.88`. The identity
category cannot tell the difference because it compares the asserted string to the asserted
string.

## 3.6 What is not covered by any environment here

Headed Windows, headed Linux, real touch hardware, DPI ≠ 1, Safari/WebKit, Firefox, Android/iOS,
assistive technology, native dialogs, print, PDF viewer, extensions, enterprise policy, OS
accessibility settings applied at the compositor level.
