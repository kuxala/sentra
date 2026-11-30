# P5 handoff

## For P7 (skill, do not edit from P5)
- Mapper, functional and chaos prompts author typed scenarios with described targets (`clickOn`), per index question 9.
- Test execution becomes `scenario run` by the orchestrator, no step-by-step agent driving.
- Triage: the orchestrator calls `triage retry` (no keys = every FAIL). Triage agents only classify and write bug notes. Per key the answer is `stable-fail | flaky | inconclusive`, `attemptId` and `retrySignature` (the retry's observed text).
- `triage record` takes `retry.attemptId` from `triage retry` and `retry.evidence` = `retrySignature`. The attempt must exist in `steps.jsonl` for that key (new check, code `retry-attempt-unknown`).
- Agents never view screenshots for targeting. Healing is by the runner: `run init` with `localModel` auto (default) starts the vision server when the model is cached.
- Model setup: `sentra-runner model import --path <dir>` (contract field is `path`, not `from`), then `model status`.

## For P4 (run-manager.ts, registry.ts)
- No edits made there. Both hooks are bound in `apps/runner/src/server.ts` by re-registering over the registry entries:
  - `run init`: wrapper calls `acquireVision()` and injects `visionUrl` / `visionUnavailableReason` into the request. Cleaner end state: move that call into `RunManager.init` and delete the wrapper.
  - `triage retry`: bound with `runs` and `registry.dispatch` (retries go through `scenario run` as a dev replay, so they share attempt numbering and slots).
- `createTriageRetryHandler()` stays callable with no args (registry.ts calls it that way). With no deps it answers `not-bound`.
- `GateSpan` (P5 text: record a `GateSpan` of type `triage-retry`) does not exist in contracts on p3-contract. Not recorded. Needs the P4 gate contract.

## For P6 (execute-scenario.ts, execute-step.ts)
- `execute-scenario.ts` logs every step with `purpose: "test"`, so triage retries count as test steps in timings. A `purpose` parameter on `executeScenario` would fix it (not P5-owned).

## Contract notes
- `ScenarioOutcome.observed` is the signature source; no dedicated signature field exists.
