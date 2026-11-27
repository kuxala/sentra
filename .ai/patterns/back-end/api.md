---
name: API
description: How the HTTP API in apps/api is layered.
---

**Location:** `apps/api/src/`

Hono on Node, run with `tsx`. One folder per resource.

## Files

| File | Does | Never |
|---|---|---|
| `{resource}/{resource}.controller.ts` | HTTP only: parse the request with a contract schema, call the service, pick the status code | Logic, data access |
| `{resource}/{resource}.service.ts` | Logic and orchestration | Touches requests or responses |
| `{resource}/{resource}.repository.ts` | Data access. In memory today | Logic |
| `app.ts` | Builds the app: creates repositories and services, mounts controllers | |
| `index.ts` | Starts the server | |

## Rules

- Parse request bodies with a schema from `@sentra/contracts` using `safeParse`. Invalid input returns 400.
- Responses are values typed by `@sentra/contracts`. Add the schema there first.
- Errors are `{ "error": "snake_case_code" }` with the matching status: 400 invalid input, 404 not found.
- Pass dependencies in: `createXController(service)`, `new XService(repository)`. No module-level singletons.
- Storage is not decided. Keep every read and write behind a repository so it changes in one place.

## Adding a resource

1. Add its schemas to `packages/contracts`.
2. Copy the `runs/` folder and rename it.
3. In `app.ts`, create the repository and service and mount the controller: `app.route("/x", createXController(service))`.

## Not decided

Storage, the error shape as a shared contract, and how the dashboard receives live events.
