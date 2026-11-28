# Compatibility profile boundaries

Adversarial fidelity analysis of `sentra-fidelity`'s browser compatibility profiles: which
observable platform differences they can reproduce, and where they produce misleading QA results.

Independent of the sibling `sentra-fidelity/detection-benchmark/` work. That directory was not
opened, reused or modified, and none of its evaluation cases appear here. Nothing outside this
directory was edited; the `sentra-fidelity/.last-profile` / `.last-real` markers written by the
shared runner were saved and restored byte-for-byte.

## Headline

Applying the Windows profile on this macOS host moves **two scored observations** from fail to pass
(monospace advance width, `<select>` box), **regresses one** input probe that stock passed, and
changes **nothing** in pixels (1/28 screenshots within the frozen noise cutoff, before and after).
Identity reaches 24/24 by copying the reference capture. Keyboard,
clipboard, native control internals, GPU, emoji and locale are unchanged in both profiles. Four of
eight identity surfaces (popup, cross-origin frame, shared worker, service worker) still report the
host platform, and a dedicated worker reports a Windows UA with a macOS `navigator.platform`.

The macOS profile on a macOS host changes **three version observations only** (the OS
`platformVersion` and both full-version-list entries), and those values belong to a
different macOS and Chrome patch than the machine it runs on.

## Read in order

| File | Content |
|---|---|
| `01-capability-audit.md` | Every profile setting traced to its implementation and classified as identity override, behaviour change, asset change, or unsupported claim |
| `02-probes.md` | The five independent probes, safety choices, reproduction commands, raw output map |
| `03-environments.md` | A/B/C provenance, exact versions, font inventory, how genuine the genuine columns are |
| `04-mismatch-table.md` | Evidence-backed tables: scored categories, field-level rows, untouched surfaces, scrollbar blindness, scoring artefacts |
| `05-qa-consequences.md` | False confidence, false alarms, useful approximations, existing overlap — all seeded and labelled |
| `06-corrective-experiments.md` | Layer attribution (measured vs hypothesis) and ranked corrective experiments, with the C++ case argued down |
| `07-coverage-statement.md` | Per-behaviour status, presentable claims, must-not-claim list, and the three closing answers |

## Method in one paragraph

Three environments per target: A genuine target capture, B stock Chrome on the execution host,
C the same Chrome with the profile applied through the production code path. For the macOS target
A and B coincide because the host *is* macOS; the Windows target uses the existing genuine CI
reference. Measurements come from a new static probe set (`probes/`) that measures document,
frame, popup and worker surfaces, font fallback chains, 17 native controls, 14 keyboard chords,
canvas/WebGL output, and simultaneous profiled/stock contexts. Nothing is collapsed into an
OS-similarity score.

## Reproduce

```sh
cd sentra-fidelity
A=analysis/compatibility-boundaries
npx tsc --noEmit -p $A/harness/tsconfig.json
npx tsx $A/harness/capture.ts --mode stock   --out $A/evidence/captures/stock-macos
npx tsx $A/harness/capture.ts --mode windows --reference reference-baselines/windows/158.0.8127.89 \
  --out $A/evidence/captures/windows-profile-on-macos
npx tsx $A/harness/capture.ts --mode macos   --reference reference-baselines/macos/158.0.8127.89 \
  --out $A/evidence/captures/macos-profile-on-macos
npx tsx $A/harness/isolation.ts  --out $A/evidence/isolation
npx tsx $A/harness/scrollbars.ts --out $A/evidence/scrollbars
npx tsx $A/harness/compare.ts
```

Scored-suite captures and the official scorer commands are in `02-probes.md`.

## Limits

Single host, single Chrome build, headless, 28 static fixtures plus five new probes. No headed
Windows or Linux capture exists, so headed/native/scrollbar claims about the target stay untested.
Reference captures are CI server images, not user desktops. Patch versions differ (`.88` vs `.89`)
and only the major version is enforced. Nothing here is a claim about Safari, Firefox, mobile,
real touch hardware or DPI scaling.

The single recommended next change, why it is not a Chromium patch, and what would justify one are
in `07-coverage-statement.md` §7.6.
