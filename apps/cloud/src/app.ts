import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import type { PlansConfig } from "@sentra/contracts";
import { createAuthMiddleware } from "./auth/auth.middleware";
import type { CloudEnv } from "./auth/auth.middleware";
import { createGithubOidcVerifier, createRemoteGithubKeySet } from "./auth/github-oidc";
import type { CloudConfig } from "./config/cloud.config";
import { createHostedRunController } from "./hosted/hosted-run.controller";
import { createModelProxyController } from "./model-proxy/model-proxy.controller";
import { createModelProviderFromConfig, ModelProxyService } from "./model-proxy/model-proxy.service";
import { createCloudRunController } from "./runs/cloud-run.controller";
import { CloudRunService } from "./runs/cloud-run.service";
import { DiskRunStorage } from "./storage/disk-run-storage";
import type { RunStorage } from "./storage/run-storage";
import { UsageRepository } from "./usage/usage.repository";
import { UsageService } from "./usage/usage.service";

/**
 * Builds Sentra Cloud: every dependency is created here, none is a module-level singleton, so a
 * test can build a second app with its own data directory and clock.
 *
 * Layout:
 * - `GET /health` is the only open API route.
 * - `/v1` is GitHub-OIDC authenticated first, then the run endpoints and the model proxy.
 * - The hosted controller answers `/r/<cloudRunId>`, `/api/c/<cloudRunId>/runs…` and `/a/…`.
 */

export interface CreateCloudAppParams {
  config: CloudConfig;
  plans: PlansConfig;
  now: () => Date;
}

export interface CloudApp {
  app: Hono;
  /** Returned for `index.ts`, which runs the retention sweeper on it. */
  storage: RunStorage;
}

export function createCloudApp({ config, plans, now }: CreateCloudAppParams): CloudApp {
  const storage = new DiskRunStorage({ dataDir: config.dataDir });
  const usage = new UsageService({
    repository: new UsageRepository({ dataDir: config.dataDir }),
    plans,
    now,
  });

  const auth = createAuthMiddleware({
    verifier: createGithubOidcVerifier({ audience: config.oidcAudience, keySet: createRemoteGithubKeySet() }),
    devAuth: config.devAuth,
  });

  const runController = createCloudRunController({
    service: new CloudRunService({
      storage,
      usage,
      plans,
      publicUrl: config.publicUrl,
      aiConfigured: config.model !== null,
      now,
      randomId: () => randomBytes(12).toString("hex"),
    }),
    // Per-file limit; the service enforces the total on the bytes it received.
    maxBodyBytes: plans.uploadLimits.maxFileBytes,
  });

  const modelProxyController = createModelProxyController({
    service: new ModelProxyService({
      // The provider strips a trailing slash from the base URL, so `<base>/chat/completions` is exact.
      provider: createModelProviderFromConfig({ model: config.model }),
      storage,
      usage,
      now,
    }),
  });

  const v1 = new Hono<CloudEnv>();
  v1.use("*", auth);
  v1.route("/", runController);
  v1.route("/", modelProxyController);

  const app = new Hono();
  app.get("/health", (c) => c.json({ status: "ok" }));
  app.route("/v1", v1);
  app.route("/", createHostedRunController({ storage, dashboardDir: config.dashboardDir, now }));

  return { app, storage };
}
