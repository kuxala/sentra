# Synthetic bug-detection benchmark

Status: **cross-platform hypothesis incomplete / not established**. See [measured report](REPORT.md), [report JSON](report/report.json) and [report HTML](report/report.html). This experiment is separate from the static fidelity scores and from product findings. Read [PROTOCOL.md](PROTOCOL.md) for the pre-measurement registration and [INVENTORY.md](INVENTORY.md) for the private synthetic oracle (never give that file to a testing agent).

This harness uses a **scripted task detector, not Sentra's model testing agents**. It can establish controlled browser differences, but cannot establish the complete Sentra hypothesis without the missing agent adapter and genuine target captures. All figures must be labeled by actual host OS.

## Run a frozen capture

From `sentra-fidelity` after `npm ci` and installing genuine stock Google Chrome major 158:

```sh
npx tsc -p detection-benchmark/tsconfig.json --noEmit
npx tsx detection-benchmark/src/run.ts --mode ground-truth --out results/my-os-truth --virtualization "physical machine or actual VM provider"
npx tsx detection-benchmark/src/run.ts --mode campaign --out results/my-os-campaign --virtualization "physical machine or actual VM provider"
npx tsx detection-benchmark/src/report.ts --results results --out report-new
```

Never rerun `prepare.ts` or `freeze.ts` on this registered corpus. `FREEZE.json` seals all inputs; commands refuse changed inputs and existing result paths. All server state is disposable/context-local; browser processes and localhost server close at exit. No app database or Sentra findings file is touched. Errors remain in `attempts.jsonl` and `run.json`.

Ground truth runs three independent faulty/repaired pairs per case. Campaign runs three repetitions of stock reference, stock host and both profiles in the frozen order. A is only eligible on an actual target OS. macOS local results are secondary controls; the primary compatibility evaluation requires Linux x86_64 host captures plus genuine Windows/macOS target captures of this exact corpus.

## Genuine references, without pretending existing fidelity captures qualify

`capture-workflow.yml` is prepared but deliberately not installed/pushed/triggered. The current task forbids pushes. In a later authorized change, install it as `.github/workflows/detection-benchmark.yml` on a branch containing this frozen benchmark. Then use GitHub CLI:

```sh
gh workflow run detection-benchmark.yml --ref YOUR_AUTHORIZED_BRANCH
gh run list --workflow detection-benchmark.yml --limit 5
gh run watch ACTUAL_RUN_ID --exit-status
gh run download ACTUAL_RUN_ID --pattern 'detection-*' --dir /tmp/sentra-detection-artifacts
```

Copy the three artifacts' distinct `*-truth`/`*-campaign` directories into a new combined result directory, retaining all files and failed runs. Pass that directory to `report.ts --results /absolute/combined-directory --out report-cross-platform`. The scorer rejects changed registration hashes and excludes other Chrome majors. A major mismatch requires a new pre-registered corpus/version policy, not an edited baseline. Hosted runners are genuine OS VMs with unknown hypervisor unless independently attested; no VMware claim.

Windows CPU/RSS telemetry is explicitly unavailable in this version. Linux/macOS sampler records the owned Chrome process tree; RSS sums may double count shared pages, and ps CPU is lifetime-average. Per-run costs contain null hardware/licence/energy/boot/install allocation. Financial savings remain unknown. The optional $7/month allocation in JSON is an illustration only.

## Evidence files

- `FREEZE.json`: frozen SHA256 inputs and registration timestamp.
- `fixtures/public.json`: opaque normal workflows; only this task data goes to detector.
- `fixtures/private.json`, `pages.json`: private truth and disposable faulty/repaired variants.
- `src/detector.ts`: generic geometry + normal workflow assertions; no private imports.
- `src/oracle.ts`: private condition verifier, applied independently to faulty and repaired variants.
- `results/*/attempts.jsonl`: every attempt, actions, observed DOM text, oracle/finding outcome and screenshot path.
- `results/*/run.json`: actual OS/build/architecture/Chrome, freeze hash, timings, process samples and financial unknowns.
- `report/report.json`, `report.html`: counts, denominators, Wilson intervals, per-category comparisons, named mismatches and full ground truth evidence.

No unit tests are run by these commands. Repeated application benchmark executions are not unit tests.

## Current measured result

Genuine macOS 26.6.2 / arm64 / stock headless Chrome 158.0.8127.88 only. Twenty seeds + ten clean controls; 17 seeds manifest, three do not. A genuine reference, B stock-host and C macOS-profile each detect the same 17/17 confirmed bugs in all three repetitions; profile gain 0 pp, false positives 0, clean alarms 0/10. This is a scripted detector, not production Sentra agents. Windows-target recall and Linux-host coverage are unmeasured. Cost savings are unknown. See REPORT.md for per-category counts, named defect/evidence list, confidence limits, actual resource measurements, retained harness failure and coverage weaknesses.
