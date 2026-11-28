# Browser-profile bug detection: INCOMPLETE / NOT ESTABLISHED

Rigorous protocol; partial execution. All defects are **synthetic**. No real Sentra product findings were created.

## Verdict

**The 80% cross-platform recall plus lower-cost hypothesis has not passed.** The only completed comparison is a same-host macOS scripted-detector control. The macOS profile adds **0 percentage points** over stock Chrome. Genuine Windows ground truth, the primary Linux-host campaign, production Sentra agents and comparable financial evidence are missing.

## What ran

Actual host: macOS 26.6.2 (25G83), Darwin 25.6.0, Apple M3 / arm64, 16 GiB. User-owned physical Mac reported; hypervisor not independently attested. Stock **Google Chrome 158.0.8127.88**, headless, 1280×900, DPR1, one active context/page. No VMware or additional OS installation.

Frozen registration: `b647c76ea4849f711606627946d3a2e22f666ed24076d2f1c7ee8fd768a21b40`. [Protocol](PROTOCOL.md), [manifest](FREEZE.json), [private inventory](INVENTORY.md), [audit](evidence/audit.json). V1 had 180/180 infrastructure failures from a serialized TypeScript helper; [all failed attempts](failed-results/registration-v1-macos-truth/attempts.jsonl) and original source are retained. The correction was registered before candidate execution. No corpus/profile/threshold changed.

Thirty cases: 20 seeded defects, 10 clean controls; three repetitions. Ground truth independently applies private outcome conditions to faulty/repaired variants in fresh contexts: **17 seeds manifest in 3/3 pairs; all 30 repaired/control variants pass in 3/3 pairs**. The deterministic detector receives public normal workflows and browser observations, without private seed IDs or oracle fields. This is API-level separation within one process, not a secure model-agent sandbox. The same author wrote fixtures and verifier; external independent review is absent.

## Detection results — macOS host → macOS target only

| Category | A: genuine macOS reference | B: stock macOS host | C: macOS profile on macOS | Profile gain |
|---|---:|---:|---:|---:|
| layout-text | 4 confirmed | 4/4 reference bugs | 4/4 reference bugs | 0 pp |
| forms | 4 confirmed | 4/4 reference bugs | 4/4 reference bugs | 0 pp |
| keyboard | 4 confirmed | 4/4 reference bugs | 4/4 reference bugs | 0 pp |
| async | 4 confirmed | 4/4 reference bugs | 4/4 reference bugs | 0 pp |
| platform | 1 confirmed | 1/1 reference bugs | 1/1 reference bugs | 0 pp |
| Total | 17 confirmed | 17/17 | 17/17 | 0 pp |

A/B/C each detect exactly **17 distinct bugs**, not 51 bugs from three repeats. Per-repeat counts are 17, 17, 17. B and C recall: 100% of this reference-detected set; illustrative case-level Wilson 95% interval **81.6–100%**. Stable findings: 17; false positives: **0**; precision **17/17**. Clean alarms: **0/10** cases in each arm (Wilson upper bound **27.8%**, so zero observations does not establish a negligible real-world rate). Misses: none in this same-OS control. Execution-level inconclusive cases: 0; infrastructure errors: 0; unexecuted local cases: 0. Case dependencies and repeated scripted checks limit these intervals.

**This is not Sentra agent discovery performance.** Normal task assertions are supplied to a scripted detector; no Claude Functional/Chaos agent, model variance or production Chromium-159 runner was evaluated. A and B are separate captures on the same machine. No Linux→macOS result or financial pass follows from this control.

## Named defects and evidence

SYN-01 through SYN-17 are confirmed on macOS and found by A/B/C-macos. Evidence below uses repeat 1; JSONL retains all repetitions.

| Synthetic ID | Mechanism | Faulty → repaired observations | Evidence |
|---|---|---|---|
| SYN-01 | Fixed desktop panel exceeds viewport | 1624 > 1280 → fits/separate | [faulty](results/local-macos-truth/screenshots/truth-1-811ec46c3548-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-811ec46c3548-repaired.png) |
| SYN-02 | Truncated action label | content 218x20, box 76x20 → fits/separate | [faulty](results/local-macos-truth/screenshots/truth-1-4598c6e40571-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-4598c6e40571-repaired.png) |
| SYN-03 | Overlapping destructive and confirm buttons | overlaps #cancel → fits/separate | [faulty](results/local-macos-truth/screenshots/truth-1-d8bb1b170835-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-d8bb1b170835-repaired.png) |
| SYN-04 | Two-line help clipped by fixed height | content 1232x36, box 1232x12 → fits/separate | [faulty](results/local-macos-truth/screenshots/truth-1-cda6b2b22cf8-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-cda6b2b22cf8-repaired.png) |
| SYN-05 | Missing email validity guard | Accepted → Invalid email | [faulty](results/local-macos-truth/screenshots/truth-1-dcb7a53d57e4-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-dcb7a53d57e4-repaired.png) |
| SYN-06 | Checkbox state ignored when saving | Notifications off → Notifications on | [faulty](results/local-macos-truth/screenshots/truth-1-b2840f1f3734-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-b2840f1f3734-repaired.png) |
| SYN-07 | Select state not propagated | USD → EUR | [faulty](results/local-macos-truth/screenshots/truth-1-4ef316bfd2cd-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-4ef316bfd2cd-repaired.png) |
| SYN-08 | Zero-based month displayed without conversion | 2026-02-01 → 2026-03-01 | [faulty](results/local-macos-truth/screenshots/truth-1-67e3869d0199-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-67e3869d0199-repaired.png) |
| SYN-09 | Enter command bound to wrong key | Unsaved → Saved | [faulty](results/local-macos-truth/screenshots/truth-1-a42002bf018f-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-a42002bf018f-repaired.png) |
| SYN-10 | Escape fails to dismiss dialog | Open → Closed | [faulty](results/local-macos-truth/screenshots/truth-1-c5746358db0e-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-c5746358db0e-repaired.png) |
| SYN-11 | Arrow key skips an option | Wednesday → Tuesday | [faulty](results/local-macos-truth/screenshots/truth-1-e066978c60c3-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-e066978c60c3-repaired.png) |
| SYN-12 | Space activation cancelled | Off → On | [faulty](results/local-macos-truth/screenshots/truth-1-93e027c7b085-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-93e027c7b085-repaired.png) |
| SYN-13 | Loading state never cleared | Loading → Loaded | [faulty](results/local-macos-truth/screenshots/truth-1-14c3e2cc6ecb-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-14c3e2cc6ecb-repaired.png) |
| SYN-14 | Retry retains failed result | Error → Loaded | [faulty](results/local-macos-truth/screenshots/truth-1-830161f93a98-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-830161f93a98-repaired.png) |
| SYN-15 | Older response replaces latest search | Old → New | [faulty](results/local-macos-truth/screenshots/truth-1-f7feb43e958f-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-f7feb43e958f-repaired.png) |
| SYN-16 | Repeated submit duplicates side effect | 2 payments → 1 payments | [faulty](results/local-macos-truth/screenshots/truth-1-9d499508ade5-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-9d499508ade5-repaired.png) |
| SYN-17 | Native primary modifier unsupported on macOS | Unsaved → Saved | [faulty](results/local-macos-truth/screenshots/truth-1-805399db3aef-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-805399db3aef-repaired.png) |
| SYN-18 | Windows download branch serves macOS installer | Not manifest on this Mac; both variants pass | [faulty](results/local-macos-truth/screenshots/truth-1-6cbe03312136-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-6cbe03312136-repaired.png) |
| SYN-19 | Fixed-width system font label may clip | Not manifest on this Mac; both variants pass | [faulty](results/local-macos-truth/screenshots/truth-1-004d110d14e2-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-004d110d14e2-repaired.png) |
| SYN-20 | Classic scrollbar consumes unbudgeted inner width | Not manifest on this Mac; both variants pass | [faulty](results/local-macos-truth/screenshots/truth-1-152b2df6d0f0-faulty.png) / [repaired](results/local-macos-truth/screenshots/truth-1-152b2df6d0f0-repaired.png) |

SYN-18 is an identity-dependent installer branch, not native OS behavior. SYN-19 (system-font clipping) and SYN-20 (scrollbar budgeting) never manifest on the Mac. SYN-17 exercises application Cmd/Ctrl mapping, **not** native OS shortcut implementation, despite the frozen inventory’s native wording. Thus no native font/scrollbar defect was validated by this run. Clean controls share some workflow templates; one notification-titled clean inventory row actually tests a second valid email, as its frozen public task shows. These weaknesses are retained, not repaired after scores.

## Windows and Linux: missing evidence

The Windows profile ran 90 local Mac attempts and produced 17 stable observations, but **Windows recall, precision, false positives, misses and profile improvement are unknown**. Every Windows-target result is unadjudicated; an empty execution-level inconclusive list in JSON does not supply missing ground truth. Its installer mismatch appears while the Mac-primary-modifier symptom disappears. Equal totals therefore do not mean equal bugs.

The 30-case genuine Windows ground-truth capture (180 faulty/repaired attempts) and Windows reference detector (90 attempts) are unexecuted. The primary Linux stock/macOS-profile/Windows-profile campaign (270 attempts) is unexecuted; genuine Linux control captures are also absent. No different-major run was accepted. All local A/B/C browser builds match exactly; profiles use frozen same-major identity-training snapshots at patch .89, which do not establish application ground truth.

[Prepared capture workflow](capture-workflow.yml) and [exact commands](README.md#genuine-references-without-pretending-existing-fidelity-captures-qualify) are available. Nothing was pushed or triggered because this task forbids pushing/deploying. Existing static fidelity artifacts were not substituted.

## Observed resources and costs

| Run | Workload | Wall | Chrome startup / context reset total | Peak owned Chrome RSS | Peak Chrome processes | Concurrency |
|---|---|---:|---:|---:|---:|---:|
| campaign | 360 case attempts | 307.12s | 3.14s / 39.23s | 711.2 MiB | 9 | 1 |
| ground-truth | 180 case attempts | 98.12s | 0.92s / 14.72s | 681.0 MiB | 7 | 1 |

These two rows have different workload volumes and are **not a savings comparison**. Comparable local campaign arm totals below each cover exactly 90 case attempts, including screenshots; they exclude block launch/close overhead and are descriptive, not a financial result.

| Local arm | Case wall sum | Per-repeat case wall sums |
|---|---:|---|
| A | 73.87s | 24.67s, 24.37s, 24.82s |
| B | 74.75s | 24.92s, 24.72s, 25.11s |
| C-macos | 78.87s | 27.27s, 25.66s, 25.94s |
| C-windows | 75.32s | 25.41s, 25.52s, 24.40s |

Campaign peak summed ps lifetime-average CPU: **163.6%**; ground truth: **152.5%**. Runner-process CPU: 13.04s and 5.96s respectively; these exclude Chrome child CPU seconds. RSS is a process sum and may double count shared memory. Chrome startup/context reset are measured; OS/VM boot and dependency-install costs are unknown. No host processes were stopped; hardware was not exclusive.

**Observed transactions initiated:** $0 rental, $0 licence purchase; **scripted-detector API usage:** 0 calls / $0. Existing hardware/licence allocation, energy, genuine reference expenditure and assistant-authoring/model costs are **unknown**, not zero. **Measured financial savings: unknown.** No cost-based hypothesis pass is possible.

**Illustration only:** $7/month ÷ (15 active days × 3–4 commits/day) = **$0.1167–$0.1556 per commit** allocated rental. This is neither measured per-run expenditure nor savings; hardware, licence and API costs are excluded.

## Reproduce and proof boundary

[README](README.md) has capture/scoring commands; [machine-readable report](report/report.json), [HTML report](report/report.html), [ground-truth review](evidence/ground-truth-review.json), [environment](evidence/environment.json) and [raw campaign](results/local-macos-campaign/attempts.jsonl) preserve the evidence. Empty-detector offline scorer ablation returns zero confirmed detections; it is not an additional browser arm.

Executed: TypeScript `tsc -p detection-benchmark/tsconfig.json --noEmit` (passed), frozen ground truth (180 valid attempts), frozen campaign (360 valid attempts), `tsx detection-benchmark/src/report.ts` (passed). No unit tests, commits, pushes, deployments, purchases or shared application-data writes. Only the new benchmark directory was created.

The broad claim remains unsupported: this run does not validate actual Sentra-agent bug recall, Linux-host cross-platform coverage, native OS equivalence, real-world app coverage, headed browsers, mobile devices or environment savings. Do not tune this corpus; any profile tuning needs a new held-out set.

**Presentation sentence:** “A local macOS scripted benchmark reproduced 17 synthetic bugs, with no profile gain over stock Chrome; cross-platform recall and cost savings remain unproven.”
