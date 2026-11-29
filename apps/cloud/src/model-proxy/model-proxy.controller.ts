import type { CloudError, OverQuotaError } from "@sentra/contracts";
import { CloudModelChatRequestSchema } from "@sentra/contracts";
import { Hono } from "hono";
import type { CloudEnv } from "../auth/auth.middleware";
import type { ModelProxyService } from "./model-proxy.service";

export interface ModelProxyControllerOptions {
  service: ModelProxyService;
}

/**
 * `POST /model/chat`, mounted at `/v1` by the app. Authentication runs before it and leaves the
 * verified identity on the context; the body never carries a repository, model or key.
 */
export function createModelProxyController({ service }: ModelProxyControllerOptions): Hono<CloudEnv> {
  const controller = new Hono<CloudEnv>();

  controller.post("/model/chat", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = CloudModelChatRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid_request" } satisfies CloudError, 400);
    }

    const result = await service.chat({ identity: c.get("identity"), request: parsed.data });

    switch (result.status) {
      case "ok":
        return c.json(result.response, 200);
      case "over-quota":
        return c.json(
          {
            error: "over_quota",
            quota: result.quota,
            message: result.message,
            usage: result.usage,
          } satisfies OverQuotaError,
          429,
        );
      case "unavailable":
        return c.json({ error: "ai_unavailable", message: result.message } satisfies CloudError, 503);
      case "not-found":
        return c.json({ error: "run_not_found" } satisfies CloudError, 404);
      case "error":
        return c.json({ error: "ai_error" } satisfies CloudError, 502);
    }
  });

  return controller;
}
