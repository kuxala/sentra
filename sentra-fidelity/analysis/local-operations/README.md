# local-operations

Operational feasibility of the local browser compatibility layer: can the five demo profiles run
reliably, repeatably and with bounded resources next to normal development work?

**Read `report.md` first.** Verdict: *Ready with these restrictions* — default 4 concurrent
executions on this machine/engine/profile mix, separate browser processes when launch-level flags
differ, `run recover` after any daemon crash, no claim above 4.

| Path | What it holds |
|---|---|
| `plan.md` | Pre-registered workload, criteria, stopping rules, repetitions and run order |
| `report.md` | Findings, measured numbers, recommendations, limits, deviations |
| `environment/host.txt` | Host hardware, OS, load, memory, swap, disk, browser builds |
| `environment/versions.json` | Pinned versions, source/fixture digests, measured commit |
| `environment/subject-drift.md` | What changed in the shared repo while the study ran |
| `environment/subject-files.sha256` | Per-file digests of the measured browser layer and fixture |
| `harness/lib.ts` | Shared instrumentation (fixture, workload, telemetry, host sampling) |
| `harness/phases.ts` | Browser launch, context, navigation, interaction, screenshot, close |
| `harness/ramp.ts` | Tiers 1, 2, 4 (8 post-hoc) using the runner's own tier verdicts |
| `harness/topology.ts` | One shared browser vs N separate browsers at N=4 |
| `harness/isolation.ts` | Six concurrent profiles on one browser: shaping, faults, identity, restore |
| `harness/recovery.ts` | Page close, engine kill, cancel during a pending request |
| `harness/daemon-lifecycle.ts` | `run init` → steps → calibrate → SIGKILL → recover → clean run |
| `harness/analyze.ts` | Aggregates `raw/*.json` into `raw/measurements.json` |
| `raw/` | Every raw measurement, plus `tmp/` disposable repo and daemon logs |

Runs, from the repository root:

```sh
B=sentra-fidelity/node_modules/.bin/tsx
A=sentra-fidelity/analysis/local-operations/harness
$B $A/phases.ts && $B $A/ramp.ts && $B $A/topology.ts && $B $A/isolation.ts \
  && $B $A/recovery.ts && $B $A/daemon-lifecycle.ts && $B $A/analyze.ts
./node_modules/.bin/tsc -p sentra-fidelity/analysis/local-operations/tsconfig.json
```

Isolation and recovery touch only processes they start; `daemon-lifecycle` uses a throwaway git
repo in `raw/tmp/` and port 5199. Nothing here modifies the product source.
