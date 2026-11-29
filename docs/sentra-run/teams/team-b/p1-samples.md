# P1 sample artifacts

Representative valid JSON for downstream phases (P2-P11). Every block below parses with the named schema from `@sentra/contracts` (`packages/contracts/src/run.ts`). Samples are illustrative: ids, paths, ports and hash strings are placeholders, not measured values. Profile hashes are real: the runner's `computeProfileHash` (first 16 hex characters of SHA-256 over the stable JSON of the definition) was applied to each bundle; other hashes (repro, plan, fingerprints) remain placeholders. P0-dependent fields are flagged in `run.ts` with `// P0-dependent`.

Conventions shown here:
- Nullable means "not recorded": tokens and cost are `null` (never `0`) unless the caller reported them. A supplied zero is valid.
- `executionKey` is the unique findings/screenshot key (logical scenario id + profile suffix, e.g. `FN-CART-DB`). `scenarioId` is the logical scenario (`FN-CART`).
- Profile hashes travel unchanged through plan, step log, triage, baseline, repro and verification.
- Shaping (bandwidth/latency) and CPU slowdown are per page: one page per execution context (`pagesPerContext: 1`). Any popup or extra page during a shaped/CPU profile is recorded as a `condition: "unshaped-page"` event (`origin: "unexpected-error"`) and the `scenario run` outcome for that execution is `BLOCKED` with a `blockedReason`. Shaped and offline profiles must set `cachePolicy.httpCache: "disabled"`; service workers are always blocked.
- The five bundles below are samples of independent settings (engine, screen, network, API rules, user behavior, CPU), not device claims. Values come from `demo-profiles.md`.

## Five profile bundles (BrowserProfile)

| Profile id | Screen | Network | API rules | User |
|---|---|---|---|---|
| desktop-baseline | 1440x900, scale 1, mouse | normal | none | normal |
| mobile-layout | 390x844, scale 2, touch | normal | none | normal |
| slow-connection | desktop | throttled: 150 ms, 1500 kbit/s down, 750 kbit/s up | none | normal |
| service-failure | desktop | normal | fixture-only `GET /api/orders` #1 HTTP 503 | normal |
| impatient-user | desktop | normal | fixture-only `POST /api/orders` #1 delay 2000 ms | double-click x2, 50 ms apart, at pending request |

Slow connection (transport shaping) and API delay are separate fields: `network.mode = "throttled"` versus `apiRules[].fault.kind = "delay"`.

`impatient-user`:

```json
{
  "id": "impatient-user",
  "revision": 1,
  "resolvedHash": "1f8c1420ed51c866",
  "engine": "chromium",
  "screen": {
    "viewport": {
      "width": 1440,
      "height": 900
    },
    "deviceScaleFactor": 1,
    "touch": false,
    "input": "mouse"
  },
  "network": {
    "mode": "normal"
  },
  "apiRules": [
    {
      "id": "submit-delay",
      "match": {
        "method": "POST",
        "relativePath": "/api/orders",
        "occurrence": 1
      },
      "trigger": {
        "kind": "after-step",
        "stepIndex": 2
      },
      "fixtureOnly": true,
      "fault": {
        "kind": "delay",
        "delayMs": 2000
      }
    }
  ],
  "user": {
    "kind": "repeat-action",
    "action": "double-click",
    "count": 2,
    "intervalMs": 50,
    "trigger": {
      "kind": "pending-request",
      "match": {
        "method": "POST",
        "relativePath": "/api/orders",
        "occurrence": 1
      }
    }
  },
  "cpuSlowdownRate": null,
  "cachePolicy": {
    "httpCache": "default",
    "serviceWorkers": "block"
  },
  "pagesPerContext": 1,
  "support": {
    "status": "supported"
  },
  "capabilityGaps": []
}
```

## ScenarioPlan (`plan.json`)

Named scope `checkout` resolves case-insensitively to flow `Checkout`. FN-CART runs under two profiles (two execution keys, one logical scenario). CH-DBLS uses a fixture because its profile injects an API delay.

```json
{
  "runId": "2026-11-28-demo",
  "flows": [
    {
      "name": "Checkout",
      "routeIds": [
        "route-cart",
        "route-checkout"
      ]
    }
  ],
  "scope": {
    "kind": "named",
    "flowNames": [
      "checkout"
    ]
  },
  "scenarios": [
    {
      "id": "FN-CART",
      "agent": "functional",
      "flow": "Checkout",
      "title": "Place an order from the cart"
    },
    {
      "id": "CH-DBLS",
      "agent": "chaos",
      "flow": "Checkout",
      "title": "Double submit while the order request is pending"
    }
  ],
  "executions": [
    {
      "executionKey": "FN-CART-DB",
      "scenarioId": "FN-CART",
      "engine": "chromium",
      "profile": {
        "id": "desktop-baseline",
        "revision": 1,
        "resolvedHash": "15e5235397f758a9",
        "engine": "chromium",
        "screen": {
          "viewport": {
            "width": 1440,
            "height": 900
          },
          "deviceScaleFactor": 1,
          "touch": false,
          "input": "mouse"
        },
        "network": {
          "mode": "normal"
        },
        "apiRules": [],
        "user": {
          "kind": "normal"
        },
        "cpuSlowdownRate": null,
        "cachePolicy": {
          "httpCache": "default",
          "serviceWorkers": "block"
        },
        "pagesPerContext": 1,
        "support": {
          "status": "supported"
        },
        "capabilityGaps": []
      },
      "agent": "functional",
      "flow": "Checkout",
      "setup": [
        {
          "kind": "open",
          "path": "/cart",
          "instruction": "Open the cart"
        }
      ],
      "actions": [
        {
          "kind": "click",
          "target": {
            "by": "text",
            "value": "Place order"
          },
          "instruction": "Submit the order",
          "expectation": {
            "kind": "text-visible",
            "text": "Order placed"
          }
        }
      ],
      "checks": [
        {
          "description": "Confirmation is shown",
          "expectation": {
            "kind": "url-contains",
            "text": "/confirmation"
          }
        }
      ],
      "timings": {
        "actionTimeoutMs": 10000,
        "executionTimeoutMs": 60000
      },
      "triggers": [],
      "expectedResult": {},
      "routeIds": [
        "route-cart",
        "route-checkout"
      ],
      "fixture": {
        "required": false
      },
      "support": {
        "status": "supported"
      }
    },
    {
      "executionKey": "FN-CART-SC",
      "scenarioId": "FN-CART",
      "engine": "chromium",
      "profile": {
        "id": "slow-connection",
        "revision": 1,
        "resolvedHash": "bdf64cd507375a0f",
        "engine": "chromium",
        "screen": {
          "viewport": {
            "width": 1440,
            "height": 900
          },
          "deviceScaleFactor": 1,
          "touch": false,
          "input": "mouse"
        },
        "network": {
          "mode": "throttled",
          "scope": "page",
          "addedLatencyMs": 150,
          "downloadKbitPerSecond": 1500,
          "uploadKbitPerSecond": 750
        },
        "apiRules": [],
        "user": {
          "kind": "normal"
        },
        "cpuSlowdownRate": null,
        "cachePolicy": {
          "httpCache": "disabled",
          "serviceWorkers": "block"
        },
        "pagesPerContext": 1,
        "support": {
          "status": "supported"
        },
        "capabilityGaps": [
          {
            "capability": "popup-transport-unshaped",
            "status": "unsupported",
            "reason": "Shaping is per page target; a popup or extra page is unshaped, so the execution is BLOCKED"
          }
        ]
      },
      "agent": "functional",
      "flow": "Checkout",
      "setup": [
        {
          "kind": "open",
          "path": "/cart",
          "instruction": "Open the cart"
        }
      ],
      "actions": [
        {
          "kind": "click",
          "target": {
            "by": "text",
            "value": "Place order"
          },
          "instruction": "Submit the order"
        }
      ],
      "checks": [
        {
          "description": "Loading state then confirmation",
          "expectation": {
            "kind": "text-visible",
            "text": "Order placed"
          }
        }
      ],
      "timings": {
        "actionTimeoutMs": 10000,
        "executionTimeoutMs": 60000
      },
      "triggers": [],
      "expectedResult": {
        "loading": "Spinner visible while the request transfers",
        "recovery": "Confirmation appears without reload"
      },
      "routeIds": [
        "route-cart",
        "route-checkout"
      ],
      "fixture": {
        "required": false
      },
      "support": {
        "status": "supported"
      }
    },
    {
      "executionKey": "CH-DBLS-IU",
      "scenarioId": "CH-DBLS",
      "engine": "chromium",
      "profile": {
        "id": "impatient-user",
        "revision": 1,
        "resolvedHash": "1f8c1420ed51c866",
        "engine": "chromium",
        "screen": {
          "viewport": {
            "width": 1440,
            "height": 900
          },
          "deviceScaleFactor": 1,
          "touch": false,
          "input": "mouse"
        },
        "network": {
          "mode": "normal"
        },
        "apiRules": [
          {
            "id": "submit-delay",
            "match": {
              "method": "POST",
              "relativePath": "/api/orders",
              "occurrence": 1
            },
            "trigger": {
              "kind": "after-step",
              "stepIndex": 2
            },
            "fixtureOnly": true,
            "fault": {
              "kind": "delay",
              "delayMs": 2000
            }
          }
        ],
        "user": {
          "kind": "repeat-action",
          "action": "double-click",
          "count": 2,
          "intervalMs": 50,
          "trigger": {
            "kind": "pending-request",
            "match": {
              "method": "POST",
              "relativePath": "/api/orders",
              "occurrence": 1
            }
          }
        },
        "cpuSlowdownRate": null,
        "cachePolicy": {
          "httpCache": "default",
          "serviceWorkers": "block"
        },
        "pagesPerContext": 1,
        "support": {
          "status": "supported"
        },
        "capabilityGaps": []
      },
      "agent": "chaos",
      "flow": "Checkout",
      "setup": [
        {
          "kind": "open",
          "path": "/cart",
          "instruction": "Open the cart"
        }
      ],
      "actions": [
        {
          "kind": "double-click",
          "target": {
            "by": "text",
            "value": "Place order"
          },
          "instruction": "Double-click submit while the order request is held"
        }
      ],
      "checks": [
        {
          "description": "Exactly one order exists",
          "expectation": {
            "kind": "text-visible",
            "text": "1 order"
          }
        }
      ],
      "timings": {
        "actionTimeoutMs": 10000,
        "executionTimeoutMs": 60000
      },
      "triggers": [
        {
          "kind": "pending-request",
          "match": {
            "method": "POST",
            "relativePath": "/api/orders",
            "occurrence": 1
          }
        }
      ],
      "expectedResult": {
        "loading": "Submit disabled while pending",
        "recovery": "One order after the delayed response"
      },
      "routeIds": [
        "route-cart"
      ],
      "fixture": {
        "required": true,
        "fixtureId": "verification-app",
        "stateSeed": "seed-checkout-1"
      },
      "support": {
        "status": "supported"
      }
    }
  ]
}
```

## TriageResult (one entry of `triage.json` results)

Confirmed outcome. A flaky result has `retry.status = "pass"` and no `bugId`; an inconclusive result has `retry.status = "blocked"|"error"` and no `bugId`. `bugId` is optional on a confirmed record until `triage record` assigns it (a duplicate defect reuses the existing id).

```json
{
  "runId": "2026-11-28-demo",
  "executionKey": "CH-DBLS-IU",
  "scenarioId": "CH-DBLS",
  "engine": "chromium",
  "profile": {
    "id": "impatient-user",
    "revision": 1,
    "resolvedHash": "1f8c1420ed51c866"
  },
  "conditionEvidence": [
    {
      "id": "ce-1",
      "executionKey": "CH-DBLS-IU",
      "attemptId": "CH-DBLS-IU-retry",
      "profileHash": "1f8c1420ed51c866",
      "condition": "api-delay",
      "scheduledAt": "2026-11-28T10:00:01.000Z",
      "firedAt": "2026-11-28T10:00:02.100Z",
      "restoredAt": "2026-11-28T10:00:04.150Z",
      "trigger": {
        "kind": "after-step",
        "stepIndex": 2
      },
      "requestMatch": {
        "method": "POST",
        "relativePath": "/api/orders",
        "occurrence": 1
      },
      "measurements": [
        {
          "metric": "delay-ms",
          "target": 2000,
          "observed": 2049
        }
      ],
      "origin": "expected-injection",
      "cleanup": "restored"
    }
  ],
  "initialObservation": {
    "observed": "Two orders created after a double click",
    "screenshotPath": "/repo/.sentra/runs/2026-11-28-demo/CH/CH-DBLS-IU-step3.png"
  },
  "reason": "Retry reproduced two orders with the same fired delay",
  "outcome": "confirmed",
  "retry": {
    "attemptId": "CH-DBLS-IU-retry",
    "evidence": "Order list shows 2 orders",
    "screenshotPath": "/repo/.sentra/runs/2026-11-28-demo/CH/CH-DBLS-IU-retry.png",
    "status": "fail"
  },
  "defectSignature": "duplicate-order-on-double-submit"
}
```

## BaselineResult (one entry of `baseline.json` results)

Eligible: two `bug-present` attempts per side with one identical defect signature, same repro hash, engine and profile hash. A dirty-only bug uses `"eligibility": { "eligible": false, "reason": "..." }` and may carry fewer or no attempts.

```json
{
  "bugId": "SN-1",
  "recordedCommit": "61b43ed0000000000000000000000000000000aa",
  "reproHash": "b81f5c0a99d2e317",
  "planHash": "4d6e2b90f1c37a58",
  "engine": "chromium",
  "profile": {
    "id": "impatient-user",
    "revision": 1,
    "resolvedHash": "1f8c1420ed51c866"
  },
  "devAttempts": [
    {
      "bugId": "SN-1",
      "baseUrl": "http://127.0.0.1:5301",
      "exitCode": 1,
      "durationMs": 4210,
      "outputTail": "",
      "reproHash": "b81f5c0a99d2e317",
      "engine": "chromium",
      "profile": {
        "id": "impatient-user",
        "revision": 1,
        "resolvedHash": "1f8c1420ed51c866"
      },
      "faultSelectors": [
        {
          "method": "POST",
          "relativePath": "/api/orders",
          "occurrence": 1
        }
      ],
      "firedConditions": [
        {
          "id": "ce-1",
          "executionKey": "CH-DBLS-IU",
          "attemptId": "CH-DBLS-IU-retry",
          "profileHash": "1f8c1420ed51c866",
          "condition": "api-delay",
          "scheduledAt": "2026-11-28T10:00:01.000Z",
          "firedAt": "2026-11-28T10:00:02.100Z",
          "restoredAt": "2026-11-28T10:00:04.150Z",
          "trigger": {
            "kind": "after-step",
            "stepIndex": 2
          },
          "requestMatch": {
            "method": "POST",
            "relativePath": "/api/orders",
            "occurrence": 1
          },
          "measurements": [
            {
              "metric": "delay-ms",
              "target": 2000,
              "observed": 2049
            }
          ],
          "origin": "expected-injection",
          "cleanup": "restored"
        }
      ],
      "fixture": {
        "fixtureId": "verification-app",
        "stateSeed": "seed-checkout-1",
        "resetId": "reset-dev-1"
      },
      "defectSignature": "duplicate-order-on-double-submit",
      "expectedObservation": "exactly one order exists",
      "completionMarker": {
        "status": "valid",
        "observation": {
          "result": "defect-present",
          "defectSignature": "duplicate-order-on-double-submit",
          "expectedObservation": "exactly one order exists",
          "measuredActual": {
            "orderCount": 2
          },
          "expectationCheck": {
            "matched": false,
            "detail": "orderCount === 1"
          },
          "defectCheck": {
            "matched": true,
            "detail": "orderCount > 1"
          }
        }
      },
      "setupState": "ready",
      "executionErrorReason": null,
      "target": "dev",
      "attemptId": "dev-1",
      "outcome": "bug-present"
    },
    {
      "bugId": "SN-1",
      "baseUrl": "http://127.0.0.1:5301",
      "exitCode": 1,
      "durationMs": 4210,
      "outputTail": "",
      "reproHash": "b81f5c0a99d2e317",
      "engine": "chromium",
      "profile": {
        "id": "impatient-user",
        "revision": 1,
        "resolvedHash": "1f8c1420ed51c866"
      },
      "faultSelectors": [
        {
          "method": "POST",
          "relativePath": "/api/orders",
          "occurrence": 1
        }
      ],
      "firedConditions": [
        {
          "id": "ce-1",
          "executionKey": "CH-DBLS-IU",
          "attemptId": "CH-DBLS-IU-retry",
          "profileHash": "1f8c1420ed51c866",
          "condition": "api-delay",
          "scheduledAt": "2026-11-28T10:00:01.000Z",
          "firedAt": "2026-11-28T10:00:02.100Z",
          "restoredAt": "2026-11-28T10:00:04.150Z",
          "trigger": {
            "kind": "after-step",
            "stepIndex": 2
          },
          "requestMatch": {
            "method": "POST",
            "relativePath": "/api/orders",
            "occurrence": 1
          },
          "measurements": [
            {
              "metric": "delay-ms",
              "target": 2000,
              "observed": 2049
            }
          ],
          "origin": "expected-injection",
          "cleanup": "restored"
        }
      ],
      "fixture": {
        "fixtureId": "verification-app",
        "stateSeed": "seed-checkout-1",
        "resetId": "reset-dev-2"
      },
      "defectSignature": "duplicate-order-on-double-submit",
      "expectedObservation": "exactly one order exists",
      "completionMarker": {
        "status": "valid",
        "observation": {
          "result": "defect-present",
          "defectSignature": "duplicate-order-on-double-submit",
          "expectedObservation": "exactly one order exists",
          "measuredActual": {
            "orderCount": 2
          },
          "expectationCheck": {
            "matched": false,
            "detail": "orderCount === 1"
          },
          "defectCheck": {
            "matched": true,
            "detail": "orderCount > 1"
          }
        }
      },
      "setupState": "ready",
      "executionErrorReason": null,
      "target": "dev",
      "attemptId": "dev-2",
      "outcome": "bug-present"
    }
  ],
  "cleanHeadAttempts": [
    {
      "bugId": "SN-1",
      "baseUrl": "http://127.0.0.1:5301",
      "exitCode": 1,
      "durationMs": 4210,
      "outputTail": "",
      "reproHash": "b81f5c0a99d2e317",
      "engine": "chromium",
      "profile": {
        "id": "impatient-user",
        "revision": 1,
        "resolvedHash": "1f8c1420ed51c866"
      },
      "faultSelectors": [
        {
          "method": "POST",
          "relativePath": "/api/orders",
          "occurrence": 1
        }
      ],
      "firedConditions": [
        {
          "id": "ce-1",
          "executionKey": "CH-DBLS-IU",
          "attemptId": "CH-DBLS-IU-retry",
          "profileHash": "1f8c1420ed51c866",
          "condition": "api-delay",
          "scheduledAt": "2026-11-28T10:00:01.000Z",
          "firedAt": "2026-11-28T10:00:02.100Z",
          "restoredAt": "2026-11-28T10:00:04.150Z",
          "trigger": {
            "kind": "after-step",
            "stepIndex": 2
          },
          "requestMatch": {
            "method": "POST",
            "relativePath": "/api/orders",
            "occurrence": 1
          },
          "measurements": [
            {
              "metric": "delay-ms",
              "target": 2000,
              "observed": 2049
            }
          ],
          "origin": "expected-injection",
          "cleanup": "restored"
        }
      ],
      "fixture": {
        "fixtureId": "verification-app",
        "stateSeed": "seed-checkout-1",
        "resetId": "reset-head-1"
      },
      "defectSignature": "duplicate-order-on-double-submit",
      "expectedObservation": "exactly one order exists",
      "completionMarker": {
        "status": "valid",
        "observation": {
          "result": "defect-present",
          "defectSignature": "duplicate-order-on-double-submit",
          "expectedObservation": "exactly one order exists",
          "measuredActual": {
            "orderCount": 2
          },
          "expectationCheck": {
            "matched": false,
            "detail": "orderCount === 1"
          },
          "defectCheck": {
            "matched": true,
            "detail": "orderCount > 1"
          }
        }
      },
      "setupState": "ready",
      "executionErrorReason": null,
      "target": "worktree-before",
      "attemptId": "head-1",
      "outcome": "bug-present"
    },
    {
      "bugId": "SN-1",
      "baseUrl": "http://127.0.0.1:5301",
      "exitCode": 1,
      "durationMs": 4210,
      "outputTail": "",
      "reproHash": "b81f5c0a99d2e317",
      "engine": "chromium",
      "profile": {
        "id": "impatient-user",
        "revision": 1,
        "resolvedHash": "1f8c1420ed51c866"
      },
      "faultSelectors": [
        {
          "method": "POST",
          "relativePath": "/api/orders",
          "occurrence": 1
        }
      ],
      "firedConditions": [
        {
          "id": "ce-1",
          "executionKey": "CH-DBLS-IU",
          "attemptId": "CH-DBLS-IU-retry",
          "profileHash": "1f8c1420ed51c866",
          "condition": "api-delay",
          "scheduledAt": "2026-11-28T10:00:01.000Z",
          "firedAt": "2026-11-28T10:00:02.100Z",
          "restoredAt": "2026-11-28T10:00:04.150Z",
          "trigger": {
            "kind": "after-step",
            "stepIndex": 2
          },
          "requestMatch": {
            "method": "POST",
            "relativePath": "/api/orders",
            "occurrence": 1
          },
          "measurements": [
            {
              "metric": "delay-ms",
              "target": 2000,
              "observed": 2049
            }
          ],
          "origin": "expected-injection",
          "cleanup": "restored"
        }
      ],
      "fixture": {
        "fixtureId": "verification-app",
        "stateSeed": "seed-checkout-1",
        "resetId": "reset-head-2"
      },
      "defectSignature": "duplicate-order-on-double-submit",
      "expectedObservation": "exactly one order exists",
      "completionMarker": {
        "status": "valid",
        "observation": {
          "result": "defect-present",
          "defectSignature": "duplicate-order-on-double-submit",
          "expectedObservation": "exactly one order exists",
          "measuredActual": {
            "orderCount": 2
          },
          "expectationCheck": {
            "matched": false,
            "detail": "orderCount === 1"
          },
          "defectCheck": {
            "matched": true,
            "detail": "orderCount > 1"
          }
        }
      },
      "setupState": "ready",
      "executionErrorReason": null,
      "target": "worktree-before",
      "attemptId": "head-2",
      "outcome": "bug-present"
    }
  ],
  "sourceFingerprint": "a73c9d10e8b2f465",
  "eligibility": {
    "eligible": true
  }
}
```

## StepLogEntry (one line of `steps.jsonl`)

```json
{
  "runId": "2026-11-28-demo",
  "sessionId": "sess-7",
  "agent": "functional",
  "engine": "chromium",
  "profile": {
    "id": "desktop-baseline",
    "revision": 1,
    "resolvedHash": "15e5235397f758a9"
  },
  "scenarioId": "FN-CART",
  "executionKey": "FN-CART-DB",
  "conditions": [
    {
      "axis": "screen",
      "requested": "1440x900 scale 1 no-touch",
      "applied": "1440x900 scale 1 no-touch"
    },
    {
      "axis": "network",
      "requested": "normal",
      "applied": "normal"
    }
  ],
  "conditionEventIds": [],
  "errors": [],
  "scenarioKey": "FN-CART-DB",
  "purpose": "test",
  "attemptId": "FN-CART-DB-a1",
  "targetInstance": "dev",
  "currentUrl": "http://localhost:5173/confirmation",
  "transportUrl": "http://localhost:5173/confirmation",
  "navigationSucceeded": true,
  "stepIndex": 1,
  "timestamp": "2026-11-28T10:01:12.000Z",
  "actionKind": "click",
  "instruction": "Submit the order",
  "target": {
    "by": "text",
    "value": "Place order"
  },
  "viewport": {
    "width": 1440,
    "height": 900
  },
  "clickPoint": {
    "x": 720,
    "y": 512
  },
  "modelLabel": "claude-sonnet-5-5",
  "expectation": {
    "kind": "text-visible",
    "text": "Order placed"
  },
  "expectationMet": true,
  "screenshot": {
    "status": "captured",
    "path": "/repo/.sentra/runs/2026-11-28-demo/FN/01-FN-CART-DB-step1.png"
  },
  "durationMs": 1830,
  "inputTokens": null,
  "outputTokens": null,
  "costUsd": null,
  "inRepro": false,
  "errorText": null
}
```

## VerifyResult, pending (`verify/SN-1.json` after `verify SN-1`)

`state.status = "awaiting-scenarios"`: not verified. Replay statuses are `null` until `verify record-scenarios`. Required keys are fixed here before replay.

```json
{
  "bugId": "SN-1",
  "worktreePath": "/repo/.sentra/worktrees/2026-11-28-demo/SN-1",
  "patchFingerprint": "d2f6a0c85b19e743",
  "changedFiles": [
    "src/routes/Cart.tsx"
  ],
  "reproBefore": {
    "status": "recorded",
    "attempts": [
      {
        "bugId": "SN-1",
        "baseUrl": "http://127.0.0.1:5301",
        "exitCode": 1,
        "durationMs": 4210,
        "outputTail": "",
        "reproHash": "b81f5c0a99d2e317",
        "engine": "chromium",
        "profile": {
          "id": "impatient-user",
          "revision": 1,
          "resolvedHash": "1f8c1420ed51c866"
        },
        "faultSelectors": [
          {
            "method": "POST",
            "relativePath": "/api/orders",
            "occurrence": 1
          }
        ],
        "firedConditions": [
          {
            "id": "ce-1",
            "executionKey": "CH-DBLS-IU",
            "attemptId": "CH-DBLS-IU-retry",
            "profileHash": "1f8c1420ed51c866",
            "condition": "api-delay",
            "scheduledAt": "2026-11-28T10:00:01.000Z",
            "firedAt": "2026-11-28T10:00:02.100Z",
            "restoredAt": "2026-11-28T10:00:04.150Z",
            "trigger": {
              "kind": "after-step",
              "stepIndex": 2
            },
            "requestMatch": {
              "method": "POST",
              "relativePath": "/api/orders",
              "occurrence": 1
            },
            "measurements": [
              {
                "metric": "delay-ms",
                "target": 2000,
                "observed": 2049
              }
            ],
            "origin": "expected-injection",
            "cleanup": "restored"
          }
        ],
        "fixture": {
          "fixtureId": "verification-app",
          "stateSeed": "seed-checkout-1",
          "resetId": "reset-vb-1"
        },
        "defectSignature": "duplicate-order-on-double-submit",
        "expectedObservation": "exactly one order exists",
        "completionMarker": {
          "status": "valid",
          "observation": {
            "result": "defect-present",
            "defectSignature": "duplicate-order-on-double-submit",
            "expectedObservation": "exactly one order exists",
            "measuredActual": {
              "orderCount": 2
            },
            "expectationCheck": {
              "matched": false,
              "detail": "orderCount === 1"
            },
            "defectCheck": {
              "matched": true,
              "detail": "orderCount > 1"
            }
          }
        },
        "setupState": "ready",
        "executionErrorReason": null,
        "target": "worktree-before",
        "attemptId": "vb-1",
        "outcome": "bug-present"
      },
      {
        "bugId": "SN-1",
        "baseUrl": "http://127.0.0.1:5301",
        "exitCode": 1,
        "durationMs": 4210,
        "outputTail": "",
        "reproHash": "b81f5c0a99d2e317",
        "engine": "chromium",
        "profile": {
          "id": "impatient-user",
          "revision": 1,
          "resolvedHash": "1f8c1420ed51c866"
        },
        "faultSelectors": [
          {
            "method": "POST",
            "relativePath": "/api/orders",
            "occurrence": 1
          }
        ],
        "firedConditions": [
          {
            "id": "ce-1",
            "executionKey": "CH-DBLS-IU",
            "attemptId": "CH-DBLS-IU-retry",
            "profileHash": "1f8c1420ed51c866",
            "condition": "api-delay",
            "scheduledAt": "2026-11-28T10:00:01.000Z",
            "firedAt": "2026-11-28T10:00:02.100Z",
            "restoredAt": "2026-11-28T10:00:04.150Z",
            "trigger": {
              "kind": "after-step",
              "stepIndex": 2
            },
            "requestMatch": {
              "method": "POST",
              "relativePath": "/api/orders",
              "occurrence": 1
            },
            "measurements": [
              {
                "metric": "delay-ms",
                "target": 2000,
                "observed": 2049
              }
            ],
            "origin": "expected-injection",
            "cleanup": "restored"
          }
        ],
        "fixture": {
          "fixtureId": "verification-app",
          "stateSeed": "seed-checkout-1",
          "resetId": "reset-vb-2"
        },
        "defectSignature": "duplicate-order-on-double-submit",
        "expectedObservation": "exactly one order exists",
        "completionMarker": {
          "status": "valid",
          "observation": {
            "result": "defect-present",
            "defectSignature": "duplicate-order-on-double-submit",
            "expectedObservation": "exactly one order exists",
            "measuredActual": {
              "orderCount": 2
            },
            "expectationCheck": {
              "matched": false,
              "detail": "orderCount === 1"
            },
            "defectCheck": {
              "matched": true,
              "detail": "orderCount > 1"
            }
          }
        },
        "setupState": "ready",
        "executionErrorReason": null,
        "target": "worktree-before",
        "attemptId": "vb-2",
        "outcome": "bug-present"
      }
    ]
  },
  "reproAfter": {
    "status": "recorded",
    "attempts": [
      {
        "bugId": "SN-1",
        "baseUrl": "http://127.0.0.1:5301",
        "exitCode": 0,
        "durationMs": 4210,
        "outputTail": "",
        "reproHash": "b81f5c0a99d2e317",
        "engine": "chromium",
        "profile": {
          "id": "impatient-user",
          "revision": 1,
          "resolvedHash": "1f8c1420ed51c866"
        },
        "faultSelectors": [
          {
            "method": "POST",
            "relativePath": "/api/orders",
            "occurrence": 1
          }
        ],
        "firedConditions": [
          {
            "id": "ce-1",
            "executionKey": "CH-DBLS-IU",
            "attemptId": "CH-DBLS-IU-retry",
            "profileHash": "1f8c1420ed51c866",
            "condition": "api-delay",
            "scheduledAt": "2026-11-28T10:00:01.000Z",
            "firedAt": "2026-11-28T10:00:02.100Z",
            "restoredAt": "2026-11-28T10:00:04.150Z",
            "trigger": {
              "kind": "after-step",
              "stepIndex": 2
            },
            "requestMatch": {
              "method": "POST",
              "relativePath": "/api/orders",
              "occurrence": 1
            },
            "measurements": [
              {
                "metric": "delay-ms",
                "target": 2000,
                "observed": 2049
              }
            ],
            "origin": "expected-injection",
            "cleanup": "restored"
          }
        ],
        "fixture": {
          "fixtureId": "verification-app",
          "stateSeed": "seed-checkout-1",
          "resetId": "reset-va-1"
        },
        "defectSignature": "duplicate-order-on-double-submit",
        "expectedObservation": "exactly one order exists",
        "completionMarker": {
          "status": "valid",
          "observation": {
            "result": "expected-behavior",
            "defectSignature": "duplicate-order-on-double-submit",
            "expectedObservation": "exactly one order exists",
            "measuredActual": {
              "orderCount": 1
            },
            "expectationCheck": {
              "matched": true,
              "detail": "orderCount === 1"
            },
            "defectCheck": {
              "matched": false,
              "detail": "orderCount > 1"
            }
          }
        },
        "setupState": "ready",
        "executionErrorReason": null,
        "target": "worktree-after",
        "attemptId": "va-1",
        "outcome": "bug-absent"
      },
      {
        "bugId": "SN-1",
        "baseUrl": "http://127.0.0.1:5301",
        "exitCode": 0,
        "durationMs": 4210,
        "outputTail": "",
        "reproHash": "b81f5c0a99d2e317",
        "engine": "chromium",
        "profile": {
          "id": "impatient-user",
          "revision": 1,
          "resolvedHash": "1f8c1420ed51c866"
        },
        "faultSelectors": [
          {
            "method": "POST",
            "relativePath": "/api/orders",
            "occurrence": 1
          }
        ],
        "firedConditions": [
          {
            "id": "ce-1",
            "executionKey": "CH-DBLS-IU",
            "attemptId": "CH-DBLS-IU-retry",
            "profileHash": "1f8c1420ed51c866",
            "condition": "api-delay",
            "scheduledAt": "2026-11-28T10:00:01.000Z",
            "firedAt": "2026-11-28T10:00:02.100Z",
            "restoredAt": "2026-11-28T10:00:04.150Z",
            "trigger": {
              "kind": "after-step",
              "stepIndex": 2
            },
            "requestMatch": {
              "method": "POST",
              "relativePath": "/api/orders",
              "occurrence": 1
            },
            "measurements": [
              {
                "metric": "delay-ms",
                "target": 2000,
                "observed": 2049
              }
            ],
            "origin": "expected-injection",
            "cleanup": "restored"
          }
        ],
        "fixture": {
          "fixtureId": "verification-app",
          "stateSeed": "seed-checkout-1",
          "resetId": "reset-va-2"
        },
        "defectSignature": "duplicate-order-on-double-submit",
        "expectedObservation": "exactly one order exists",
        "completionMarker": {
          "status": "valid",
          "observation": {
            "result": "expected-behavior",
            "defectSignature": "duplicate-order-on-double-submit",
            "expectedObservation": "exactly one order exists",
            "measuredActual": {
              "orderCount": 1
            },
            "expectationCheck": {
              "matched": true,
              "detail": "orderCount === 1"
            },
            "defectCheck": {
              "matched": false,
              "detail": "orderCount > 1"
            }
          }
        },
        "setupState": "ready",
        "executionErrorReason": null,
        "target": "worktree-after",
        "attemptId": "va-2",
        "outcome": "bug-absent"
      }
    ]
  },
  "otherRepros": {
    "requiredBugIds": [],
    "results": []
  },
  "impactedScenarios": [
    {
      "executionKey": "CH-DBLS-IU",
      "selectionReason": "bug's own scenario",
      "ownScenario": true,
      "baselineStatus": null,
      "patchedStatus": null,
      "baselineDefectSignature": null,
      "patchedDefectSignature": null
    },
    {
      "executionKey": "FN-CART-DB",
      "selectionReason": "Cart.tsx is a source file of route-cart",
      "ownScenario": false,
      "baselineStatus": null,
      "patchedStatus": null,
      "baselineDefectSignature": null,
      "patchedDefectSignature": null
    }
  ],
  "incompleteReasons": [],
  "state": {
    "status": "awaiting-scenarios",
    "baselinePort": 5301,
    "patchedPort": 5302
  }
}
```

## VerifyResult, verified (after `verify record-scenarios SN-1`)

Same record after replays (no other repros required). Only the changed fields are shown; the full record parses with `VerifyResultSchema`.

```json
{
  "state": {
    "status": "verified"
  },
  "impactedScenarios": [
    {
      "executionKey": "CH-DBLS-IU",
      "selectionReason": "bug's own scenario",
      "ownScenario": true,
      "baselineStatus": "FAIL",
      "patchedStatus": "PASS",
      "baselineDefectSignature": "duplicate-order-on-double-submit",
      "patchedDefectSignature": null
    },
    {
      "executionKey": "FN-CART-DB",
      "selectionReason": "Cart.tsx is a source file of route-cart",
      "ownScenario": false,
      "baselineStatus": "PASS",
      "patchedStatus": "PASS",
      "baselineDefectSignature": null,
      "patchedDefectSignature": null
    }
  ]
}
```

Fails closed (schema rejects) when: reasons remain in `incompleteReasons`; a required repro side is missing or has fewer than two attempts; a before/after attempt differs in repro hash, engine or profile hash; a fault selector has no fired condition event; an other-repro result is missing or equal only as `script-error`/`blocked`; a replay status is `null`; the own scenario is not FAIL then PASS; a passing baseline scenario fails after the patch; a known failure changes its defect signature.

## CapacityResult (`capacity.json`)

Real P0 tiers (preliminary, tiny fixture workload, one machine, one run per tier; effective slots stay at the last validated tier). 50 was not run: the pre-declared admission rule stopped it, so it is `untested`, never extrapolated. `effectiveSlots` cannot exceed min(requested, validated, 50). P11 revalidates the integrated workload.

```json
{
  "runId": "2026-11-28-demo",
  "measuredAt": "2026-11-28T09:30:00.000Z",
  "requestedCeiling": 50,
  "hardCeiling": 50,
  "tiers": [
    {
      "status": "validated",
      "slots": 1,
      "measured": {
        "mix": [
          "desktop-baseline"
        ],
        "wallMs": 1123,
        "executions": 1,
        "passed": 1,
        "failed": 0,
        "timeouts": 0,
        "peakProcesses": 4,
        "peakContexts": 1,
        "peakPages": 1,
        "idleRssMiB": 320,
        "peakRssSumMiB": 471,
        "cpuSecondsTotal": 0.33,
        "meanCpuPercent": 29,
        "peakIntervalCpuPercent": 20,
        "execMsP50": 1123,
        "execMsMax": 1123,
        "throughputPerSecond": 0.89,
        "swapUsedMiBBefore": 2440.69,
        "swapUsedMiBAfter": 2440.69,
        "sampleCount": 5
      }
    },
    {
      "status": "validated",
      "slots": 2,
      "measured": {
        "mix": [
          "desktop-baseline",
          "mobile-layout"
        ],
        "wallMs": 1068,
        "executions": 2,
        "passed": 2,
        "failed": 0,
        "timeouts": 0,
        "peakProcesses": 5,
        "peakContexts": 2,
        "peakPages": 2,
        "idleRssMiB": 292,
        "peakRssSumMiB": 565,
        "cpuSecondsTotal": 0.53,
        "meanCpuPercent": 50,
        "peakIntervalCpuPercent": 34,
        "execMsP50": 1068,
        "execMsMax": 1068,
        "throughputPerSecond": 1.87,
        "swapUsedMiBBefore": 2440.69,
        "swapUsedMiBAfter": 2440.69,
        "sampleCount": 5
      }
    },
    {
      "status": "validated",
      "slots": 5,
      "measured": {
        "mix": [
          "desktop-baseline",
          "mobile-layout",
          "slow-connection",
          "service-failure",
          "impatient-user"
        ],
        "wallMs": 2606,
        "executions": 5,
        "passed": 5,
        "failed": 0,
        "timeouts": 0,
        "peakProcesses": 8,
        "peakContexts": 5,
        "peakPages": 5,
        "idleRssMiB": 340,
        "peakRssSumMiB": 917,
        "cpuSecondsTotal": 1.15,
        "meanCpuPercent": 44,
        "peakIntervalCpuPercent": 58,
        "execMsP50": 1129,
        "execMsMax": 2606,
        "throughputPerSecond": 1.92,
        "swapUsedMiBBefore": 2440.69,
        "swapUsedMiBAfter": 2440.69,
        "sampleCount": 7
      }
    },
    {
      "status": "validated",
      "slots": 10,
      "measured": {
        "mix": [
          "desktop-baseline",
          "mobile-layout",
          "slow-connection",
          "service-failure",
          "impatient-user"
        ],
        "wallMs": 2654,
        "executions": 10,
        "passed": 10,
        "failed": 0,
        "timeouts": 0,
        "peakProcesses": 13,
        "peakContexts": 10,
        "peakPages": 10,
        "idleRssMiB": 351,
        "peakRssSumMiB": 1443,
        "cpuSecondsTotal": 2.1,
        "meanCpuPercent": 79,
        "peakIntervalCpuPercent": 104,
        "execMsP50": 1222,
        "execMsMax": 2654,
        "throughputPerSecond": 3.77,
        "swapUsedMiBBefore": 2432.69,
        "swapUsedMiBAfter": 2432.69,
        "sampleCount": 7
      }
    },
    {
      "status": "validated",
      "slots": 20,
      "measured": {
        "mix": [
          "desktop-baseline",
          "mobile-layout",
          "slow-connection",
          "service-failure",
          "impatient-user"
        ],
        "wallMs": 2891,
        "executions": 20,
        "passed": 20,
        "failed": 0,
        "timeouts": 0,
        "peakProcesses": 23,
        "peakContexts": 20,
        "peakPages": 20,
        "idleRssMiB": 342,
        "peakRssSumMiB": 2542,
        "cpuSecondsTotal": 3.98,
        "meanCpuPercent": 138,
        "peakIntervalCpuPercent": 142,
        "execMsP50": 1598,
        "execMsMax": 2891,
        "throughputPerSecond": 6.92,
        "swapUsedMiBBefore": 2432.69,
        "swapUsedMiBAfter": 2432.69,
        "sampleCount": 8
      }
    },
    {
      "status": "untested",
      "slots": 50,
      "reason": "Admission rule stopped the ramp: projected peak RSS 5839 MiB exceeds the 5530 MiB limit (90% of the 6144 MiB budget). Not extrapolated."
    }
  ],
  "validatedSlots": 20,
  "effectiveSlots": 20,
  "machine": {
    "os": "macOS",
    "osVersion": "26.6.2",
    "arch": "arm64",
    "cpuModel": "Apple M3",
    "logicalCpus": 8,
    "memoryBytes": 17179869184,
    "node": "24.21.0",
    "playwright": "1.65.1",
    "engine": "chromium",
    "engineVersion": "159.0.8154.6",
    "launchMode": "headless-shell"
  },
  "profileMix": [
    {
      "id": "desktop-baseline",
      "revision": 1,
      "resolvedHash": "15e5235397f758a9"
    },
    {
      "id": "mobile-layout",
      "revision": 1,
      "resolvedHash": "5ca746e87b4b48c3"
    },
    {
      "id": "slow-connection",
      "revision": 1,
      "resolvedHash": "bdf64cd507375a0f"
    },
    {
      "id": "service-failure",
      "revision": 1,
      "resolvedHash": "76c7c1853d6b12ec"
    },
    {
      "id": "impatient-user",
      "revision": 1,
      "resolvedHash": "1f8c1420ed51c866"
    }
  ],
  "fingerprint": "e07a91b3c44d5f26",
  "workload": {
    "id": "p0-fixture-v1",
    "hash": "6c1d77e0a3f9b852",
    "description": "navigate, load, assert, fill, submit, 200 kB fetch, screenshot, server-side side-effect count",
    "fixtureId": "scratch-fixture",
    "perExecutionSteps": 8
  },
  "topology": {
    "browserProcesses": 1,
    "contextsPerBrowser": 20,
    "pagesPerContext": 1
  },
  "budgets": {
    "maxPeakRssSumMiB": 6144,
    "maxMeanCpuPercent": 600,
    "stageDeadlineMs": 120000,
    "actionTimeoutMs": 10000,
    "maxSwapGrowthMiB": 256,
    "admissionRssHeadroom": 0.9
  },
  "unsupportedTelemetry": [
    {
      "field": "per-context memory",
      "reason": "not exposed by Chromium here"
    },
    {
      "field": "GPU memory",
      "reason": "not exposed"
    },
    {
      "field": "host-wide CPU%",
      "reason": "not sampled"
    }
  ]
}
```

## RunConfig port binding

`startCommand` must contain `{port}` (`"portBinding": { "kind": "placeholder" }`), e.g. `vite --port {port} --strictPort`. `{ "kind": "env", "variable": "PORT", "startupCheckPassed": true }` is accepted only after a startup check proved the app honors PORT (Vite ignores it). See the partial-run sample below.

## RunRecord, partial run (`run.json`, cancelled during testing)

`state.phase = "cancelled"` requires `endedAt` and `reason`. `finished` is rejected unless every planned phase is in `completedPhases` (report-only plans skip `fixing` and `verifying`).

```json
{
  "config": {
    "runId": "2026-11-28-demo",
    "name": "demo",
    "appUrl": "http://localhost:5173",
    "repoPath": "/Users/dev/militaryspend",
    "startCommand": "npm run dev -- --port {port}",
    "portBinding": {
      "kind": "placeholder"
    },
    "engines": [
      "chromium"
    ],
    "profiles": [
      {
        "id": "desktop-baseline",
        "revision": 1,
        "resolvedHash": "15e5235397f758a9"
      },
      {
        "id": "mobile-layout",
        "revision": 1,
        "resolvedHash": "5ca746e87b4b48c3"
      },
      {
        "id": "slow-connection",
        "revision": 1,
        "resolvedHash": "bdf64cd507375a0f"
      },
      {
        "id": "service-failure",
        "revision": 1,
        "resolvedHash": "76c7c1853d6b12ec"
      },
      {
        "id": "impatient-user",
        "revision": 1,
        "resolvedHash": "1f8c1420ed51c866"
      }
    ],
    "requestedBrowserSlots": 10,
    "capacityArtifact": {
      "path": ".sentra/runs/2026-11-28-demo/capacity.json"
    },
    "fixture": {
      "declared": false
    },
    "browserLocalState": {
      "supported": true
    },
    "scope": {
      "kind": "all"
    },
    "mode": "fix",
    "agents": [
      "functional",
      "chaos",
      "visual"
    ],
    "commitSha": "61b43ed0000000000000000000000000000000aa",
    "gitStatus": " M src/App.jsx",
    "sourceFingerprint": {
      "hash": "a73c9d10e8b2f465",
      "includesTracked": true,
      "includesUntracked": true,
      "exclusions": [
        ".git",
        ".sentra",
        "node_modules",
        "dist"
      ]
    },
    "startedAt": "2026-11-28T10:00:00.000Z",
    "executionDeadlineAt": "2026-11-28T10:30:00.000Z",
    "limits": {
      "executionBudgetMs": 1800000,
      "cleanupGraceMs": 120000,
      "actionTimeoutMs": 10000,
      "startupTimeoutMs": 60000,
      "reproTimeoutMs": 60000,
      "fixAgentTimeoutMs": 300000,
      "maxModelTestingRoles": 3,
      "maxFixAuthors": 2
    }
  },
  "state": {
    "phase": "cancelled",
    "endedAt": "2026-11-28T10:12:40.000Z",
    "reason": "`sentra stop` received during testing"
  },
  "completedPhases": [
    "preparing",
    "mapping"
  ],
  "sourceDrift": {
    "checkedAt": "2026-11-28T10:12:00.000Z",
    "drifted": false,
    "observedFingerprint": "a73c9d10e8b2f465",
    "changedPaths": []
  },
  "updatedAt": "2026-11-28T10:12:41.000Z"
}
```

## Runner command envelope

Request, discriminated by `command`:

```json
{ "command": "run init", "name": "demo", "appUrl": "http://localhost:5173", "repoPath": "/Users/dev/militaryspend",
  "startCommand": "npm run dev -- --port {port}", "scope": { "kind": "all" }, "mode": "fix",
  "agents": ["functional", "chaos", "visual"], "requestedBrowserSlots": 10 }
```

Response, same `command`, then `ok`:

```json
{ "command": "table", "ok": true, "result": { "markdown": "| Group | Scenarios | Routes covered |\n|---|---|---|" } }
{ "command": "table", "ok": false, "error": { "code": "run-not-found", "message": "No run folder for 2026-11-28-demo" } }
```

Commands: `daemon start`, `daemon stop`, `daemon status`, `session open`, `session close`, `run init`, `run phase`, `run end`, `run stop`, `run recover`, `capacity calibrate`, `step`, `scenario run`, `visual check`, `map`, `plan validate`, `plan render`, `scenario visited`, `repro run`, `repro check`, `baseline check`, `worktree create`, `verify`, `verify record-scenarios`, `triage record`, `table`, `metrics`, `report`.
