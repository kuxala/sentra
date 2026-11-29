import { serve } from "@hono/node-server";
import { createCloudApp } from "./app";
import { loadCloudConfig, loadPlans } from "./config/cloud.config";
import { startRetentionSweeper } from "./storage/retention-sweeper";

/**
 * Starts Sentra Cloud. Config and plans are validated before a port opens: an invalid environment
 * prints every problem and exits 1. SIGINT/SIGTERM (and SIGBREAK on Windows) stop the retention
 * sweeper and close the listener, the same signal list the runner uses.
 */

const IS_WINDOWS = process.platform === "win32";
const SHUTDOWN_SIGNALS: NodeJS.Signals[] = IS_WINDOWS ? ["SIGINT", "SIGTERM", "SIGBREAK"] : ["SIGINT", "SIGTERM"];

function exitWithProblems(problems: string[]): never {
  for (const problem of problems) {
    console.error(problem);
  }
  process.exit(1);
}

const configResult = loadCloudConfig({ env: process.env });
if (configResult.status === "invalid") {
  exitWithProblems(configResult.problems);
}
const config = configResult.config;

const plansResult = loadPlans({ path: config.plansFile });
if (plansResult.status === "invalid") {
  exitWithProblems(plansResult.problems);
}
const plans = plansResult.plans;

const now = (): Date => new Date();
const { app, storage } = createCloudApp({ config, plans, now });
const sweeper = startRetentionSweeper({
  storage,
  intervalMs: config.sweepIntervalMs,
  now,
  log: (message) => console.info(message),
});

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.info(`sentra cloud listening on http://${config.host}:${info.port} (public ${config.publicUrl})`);
});

let stopping = false;
for (const signal of SHUTDOWN_SIGNALS) {
  process.once(signal, () => {
    if (stopping) {
      return;
    }
    stopping = true;
    sweeper.stop();
    server.close(() => process.exit(0));
    if ("closeAllConnections" in server) {
      server.closeAllConnections();
    }
  });
}
