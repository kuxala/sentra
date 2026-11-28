# Subject drift during the study

The shared repository moved while this study ran (three agents plus this one). Recorded so the
numbers are not attributed to a tree that never existed.

| Time (local, 2026-11-28) | Event |
|---|---|
| 20:06:14 | Environment captured. `git status` for `apps/runner/src`, `packages/contracts/src` and the fixture was clean at `90ba7b5`; `runnerSrcHash = 2b8bf1af8dd3d664…`. |
| 20:06:14 | HEAD moved `60ff6ee → 90ba7b5` (another agent's commit) just before the first measurement. |
| 20:07–20:13 | `phases`, `ramp`, `topology`, `isolation`, `recovery` ran. Each script asserts its own start/end digest and would have aborted on a change; none did. |
| 20:17–20:18 | Another agent edited `apps/runner/src/{cli.ts,run/app-health.ts,run/preflight.ts,run/run-folder.ts}` and `packages/contracts/src/run.ts`. |
| 20:31–20:32 | `daemon-lifecycle` ran against that later working tree. Its own digest assertion also passed. |
| 20:34 | `git diff 90ba7b5 -- apps/runner/src/browser apps/runner/src/run/{capacity,calibration,telemetry,scheduler,resources,recovery,limits,fixture-instances,screenshots}.ts apps/runner/test-fixtures/verification-app` is **empty**. |

Consequence: every dataset in this folder measured the same browser layer, capacity/calibration
logic, telemetry, scheduler, journal, recovery code and fixture as commit `90ba7b5`. The only
difference for the daemon phase is CLI/preflight/app-health/run-folder/contracts code, which the
daemon phases exercise but which does not change the browser lifecycle or capacity rules.

`environment/subject-files.sha256` lists the 30 measured browser-layer and fixture files with their
digests as of the last measurement.
