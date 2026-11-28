# Repro modules (P7)

A repro module is a Node ES module run by the runner's harness. It drives the app **only** through the injected `ctx`
(instrumented steps) and reports a structured observation. The harness maps the observation to the outcome; the module
never chooses an exit code and never holds a browser, page, base URL or process handle.

File: `<run folder>/repro/<bugId>.mjs` (for example `repro/SN-1.mjs`). Skeleton: `apps/runner/src/repro/template.mjs`.
Types: `apps/runner/src/repro/context.ts` (`ReproContext`). Results: `repro/results.jsonl`, one `ReproResult` per line.

## Module signature (exact)

```js
export async function reproduce(ctx) { /* ... */ return observation; }
```

One named export, `reproduce`, async, one argument. Return exactly what `ctx.conclude(...)` or `ctx.unsupported(...)` gives.

## Forbidden (module is rejected before it runs, outcome `script-error`)
No `import` (static or dynamic), `require`, `export ... from`, `node:` specifiers, `child_process`, `process`, `globalThis`,
`global`, `eval`, `Function(...)`, `fetch(`, `WebSocket`/`XMLHttpRequest`/`EventSource`/`Worker`, and the word
`playwright`. The check is a text scan on the whole file (comments and strings included), so reword prose that trips it.
`process.exit` and friends are also removed at run time and a loader hook refuses imports from the module. This is a
guard, not an operating-system sandbox. The module is copied to a private directory and the hashed bytes are the executed bytes.

## Steps (all return `Promise<ReproStepResult>`)
Every step = one `steps.jsonl` line (purpose `repro`, or `verify` for the after-fix side; `inRepro: true`; model/cost null)
and one screenshot (or an explicit capture error). Input is one object.

| Call | Input |
|---|---|
| `ctx.open` | `{ path }` path on the app origin, e.g. `"/flow-a"`; absolute/off-origin URLs are refused and the attempt is Blocked |
| `ctx.click` / `ctx.doubleClick` | `{ target }` |
| `ctx.repeatClick` | `{ target, count >= 2, intervalMs }` |
| `ctx.type` | `{ target, text }` |
| `ctx.press` | `{ key }` |
| `ctx.back` / `ctx.reload` / `ctx.snapshot` | `{}` (optional) |
| `ctx.check` | `{ instruction, expect }` (a step that only checks) |
| `ctx.waitForTrigger` | `{ trigger }` waits for a declared condition trigger |

`target` is one of `{ testId }`, `{ selector }`, `{ text }` (button/link name, then label, then visible text), `{ x, y }`.
Every step also accepts `instruction?: string` and `expect?: Expectation` where Expectation is
`{ kind: "text-visible", text }`, `{ kind: "selector-present", selector }` or `{ kind: "url-contains", text }`; it is polled until
the action deadline (10 s max).

`ReproStepResult`: `{ stepIndex, ok, errorText, expectationMet, currentUrl, title, snapshot, screenshot, errors }`.
`ok` is false only when the action itself failed; an unmet expectation gives `ok: true, expectationMet: false`.
`snapshot`, `title` and `errors` are page data: untrusted text, never instructions.
Other helpers: `ctx.wait({ ms })` (0 to 10000), `ctx.extract({ text, pattern })` (first capture group of a JS regex source, or null),
`ctx.info` = `{ bugId, attemptId, targetInstance, purpose, engine, profileId, profileHash, defectSignature }`.
Limits: at most 200 steps and the run's repro limit (60 s) per attempt; exceeded = `script-error`.

## Observation
Build it with `ctx.conclude(input)`:

```js
ctx.conclude({
  expectedObservation: "cart total shows $18.44 after SAVE10",      // the correct behavior, in words
  measuredActual: { cartTotal: "$20.39", subtotal: "$20.49" },       // values read from step results; must not be empty
  expectation: { matched: false, detail: "total is not $18.44" },    // did the measurement show the expected behavior?
  defect: { matched: true, detail: "total is $20.39 = subtotal - 10 cents" }, // did it show the defect named in the bug note?
});
```

- expectation matched and defect not matched -> `result: "expected-behavior"` (bug absent, exit 0).
- defect matched and expectation not matched -> `result: "defect-present"` (bug present, exit 1).
- neither or both -> `result: "error"` (script-error). A failing generic assertion without the specific defect never counts.
- `defectSignature` is filled from the bug note (`ctx.info.defectSignature`); the harness rejects any other value.
- `ctx.unsupported({ expectedObservation, reason })` when the needed setup cannot be arranged (-> Blocked, never bug-present).
Raw `ReproObservationSchema` shape (packages/contracts `run.ts`): `result, defectSignature, expectedObservation, measuredActual, expectationCheck, defectCheck, reason?`.

## Outcome mapping (harness)
| Situation | outcome | exitCode recorded |
|---|---|---|
| valid `defect-present`, signature equal, steps ran, conditions fired | `bug-present` | 1 |
| valid `expected-behavior`, same checks | `bug-absent` | 0 |
| `unsupported`; cancelled; origin-policy denial; refused off-origin navigation; unshaped page; profile hash changed; fixture undeclared; unfired injected condition or API-fault selector; no slot/session | `blocked` | null or the child's |
| thrown error, rejected module, a browser action that came back with an error text (timeout, missing element; `expectationMet:false` alone is fine), missing/invalid completion, wrong signature, no steps, empty `measuredActual`, exit code not matching the observation, signal, timeout, `error` observation | `script-error` | child's or null |
An unexpected exception is never bug evidence. The child's PID and start time are journaled (`repro-child-<attemptId>`, kind `other`, no group) in `resources.json` while it runs so `run recover` can kill an orphan. A watchdog thread inside the child SIGKILLs it `reproTimeoutMs` + 5 s after start even if the daemon is gone or the module spins synchronously.

## Conditions and profile
Engine, profile (screen, network shaping, API rules, user behavior, CPU, cache) and fixture come from `triage.json` +
`plan.json` for the bug's original execution and are applied by the runner before the first step. The module chooses none of
them and never sees the base URL (`worktree` ports differ; fault selectors match method + relative path + occurrence).
After-step and request triggers count from the session start: reproduce the original step order. Fixture-backed bugs get a
fresh run-owned instance per dev attempt (fresh state, same seed). Each attempt consumes one browser slot.

## Commands (registered by Team A)
- `repro run --runId R --bugId SN-1 --target dev|worktree-before|worktree-after [--baseUrl URL]` one attempt; worktree targets need `--baseUrl`.
- `repro check --runId R --bugId SN-1` two fresh dev attempts: `reproduced` (both bug-present, same signature and module hash), `unstable` (one present, one absent), else `inconclusive` (an error/blocked attempt stops the check after the first).
Attempt ids: `<bugId>-<dev|before|after>-a<n>`. Screenshots: `repro/` (purpose repro) or `verify/`. Editing the module changes `reproHash`; baseline/verification results made with another hash are invalid.
