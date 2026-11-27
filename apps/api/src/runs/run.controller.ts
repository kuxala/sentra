import { RunInputSchema } from "@sentra/contracts";
import { Hono } from "hono";
import type { RunService } from "./run.service";

export function createRunController(service: RunService): Hono {
  const controller = new Hono();

  controller.post("/", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = RunInputSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid_run_input", issues: parsed.error.issues }, 400);
    }
    return c.json(service.create(parsed.data), 201);
  });

  controller.get("/:id", (c) => {
    const run = service.get(c.req.param("id"));
    if (!run) {
      return c.json({ error: "run_not_found" }, 404);
    }
    return c.json(run, 200);
  });

  return controller;
}
