---
name: Contracts
description: Zod schemas shared by every stage and the front end.
---

**Location:** `packages/contracts/src/index.ts`

## Rules

- Every shape that crosses a boundary (stage to stage, back end to front end, mock to component) is defined here, once.
- Export the schema and its inferred type together. Never redeclare the type somewhere else.

```ts
export const XSchema = z.object({ id: z.string().min(1) });
export type X = z.infer<typeof XSchema>;
```

- Parse at boundaries: mocks, files, network responses, model output. Trust the type inside.
- Use `z.discriminatedUnion` for values with variants, such as events and states.
- Import Zod as `import * as z from "zod"`. This is Zod 4: string formats are top-level (`z.url()`, `z.email()`).
- A shape listed under Open in `.ai/architecture/README.md` is not decided. Propose it; do not invent it silently.
