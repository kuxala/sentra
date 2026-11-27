import { Hono } from "hono";
import { createRunController } from "./runs/run.controller";
import { RunRepository } from "./runs/run.repository";
import { RunService } from "./runs/run.service";

export function createApp(): Hono {
  const app = new Hono();
  const runService = new RunService(new RunRepository());

  app.get("/health", (c) => c.json({ status: "ok" }));
  app.route("/runs", createRunController(runService));

  return app;
}
