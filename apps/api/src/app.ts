import { Hono } from "hono";
import { loadRunFolderConfig } from "./run-folders/run-folder.config";
import { createRunFolderController } from "./run-folders/run-folder.controller";
import { RunFolderRepository } from "./run-folders/run-folder.repository";
import { RunFolderService } from "./run-folders/run-folder.service";
import { createRunController } from "./runs/run.controller";
import { RunRepository } from "./runs/run.repository";
import { RunService } from "./runs/run.service";

export function createApp(): Hono {
  const app = new Hono();
  const runService = new RunService(new RunRepository());

  app.get("/health", (c) => c.json({ status: "ok" }));
  // Disk read model first: GET /runs, /runs/:id, events and files answer from run folders; POST /runs falls through.
  const { runsRoot } = loadRunFolderConfig({ env: process.env });
  app.route("/runs", createRunFolderController(new RunFolderService(new RunFolderRepository({ runsRoot }))));
  app.route("/runs", createRunController(runService));

  return app;
}
