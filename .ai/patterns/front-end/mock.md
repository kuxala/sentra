---
name: JSON Mocks
description: How main-fe gets data before a backend exists.
---

**Location:** `apps/main-fe/src/mocks/`

Mocks and the built-in simulation (`mission-control/sim.ts`) are fallbacks for offline development only. Real data comes from the API (`apps/api`) through the `/api` proxy, parsed with the contract schemas in `src/api/`. When the API is unreachable the dashboard falls back to the simulation and labels it "Simulated · API offline". Never present mock or simulated data as a real run.

Mocks are JSON files. No MSW, no network handlers, no fake server.

## Rules

- One file per resource: `{resource}.mock.json`.
- The shape comes from a schema in `packages/contracts`. Add or change the schema first, then the JSON.
- `mocks/index.ts` parses every file with its schema and exports the typed result. A mock that drifts from the contract fails when the app starts.
- Components import from `mocks`, never from a `.json` file.
- Keep the data small and realistic.

## Adding a mock

1. Add `XSchema` to `packages/contracts` (see `.ai/patterns/packages/contracts.md`).
2. Create `x.mock.json`.
3. Export it from `mocks/index.ts`:

```ts
import { XSchema } from "@sentra/contracts";
import xJson from "./x.mock.json";

export const x = XSchema.parse(xJson);
```

For a list, use `XSchema.array().parse(xJson)`.

## Real endpoints

Mocks give way to the API per resource: add the client in `src/api/`, parse the response with the contract schema, and keep the mock only as the offline fallback. The run dashboard is already on the API (`GET /runs`, `GET /runs/:id`, SSE `GET /runs/:id/events`).
