import {
  BOT_PROTECTION_MESSAGE,
  LocalRunCapabilitySchema,
  LocalRunErrorSchema,
  LocalStartRunAcceptedSchema,
  LocalStartRunRequestSchema,
  targetModeForUrl,
} from "@sentra/contracts";
import type { TargetMode } from "@sentra/contracts";
import { Hono } from "hono";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { checkFirstLoad } from "../commands/live-site";
import type { FirstLoadResult } from "../commands/live-site";

/**
 * The local dashboard's "start a run" endpoint. It exists only on the CLI's loopback stack: a hosted
 * dashboard never mounts it, because a browser page must not be able to start runs on a server.
 *
 * The controller answers immediately and lets the run continue in the background, so a closed tab
 * does not cancel a run. One run at a time: the flag is set before the first network call and stays
 * set until the started run settles.
 */

const INVALID_URL_MESSAGE = "Enter an http or https URL.";
const OWNERSHIP_MESSAGE = "Confirm that you own this site or have permission to test it.";
const ALREADY_STARTING_MESSAGE = "A run is already starting.";

/** A run is starting or under way; another request must not start a second one. */
let runStarting = false;

export interface StartLocalRunParams {
  appUrl: string;
  targetMode: TargetMode;
}

export interface CheckLoadParams {
  appUrl: string;
}

export interface LocalRunControllerDeps {
  startRun: (params: StartLocalRunParams) => Promise<void>;
  /** The first-load check; defaults to `checkFirstLoad`, so a test can inject the answer. */
  checkLoad?: (params: CheckLoadParams) => Promise<FirstLoadResult>;
}

interface ErrorReplyParams {
  context: Context;
  status: ContentfulStatusCode;
  message: string;
}

function errorReply({ context, status, message }: ErrorReplyParams): Response {
  return context.json(LocalRunErrorSchema.parse({ error: message }), status);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createLocalRunController({ startRun, checkLoad = checkFirstLoad }: LocalRunControllerDeps): Hono {
  const controller = new Hono();

  controller.get("/capability", (c) => c.json(LocalRunCapabilitySchema.parse({ canStartRuns: true }), 200));

  controller.post("/run", async (c) => {
    if (runStarting) {
      return errorReply({ context: c, status: 409, message: ALREADY_STARTING_MESSAGE });
    }
    // Set before `checkLoad`: two rapid clicks must not both pass the check.
    runStarting = true;
    let handedOff = false;
    try {
      const body: unknown = await c.req.json().catch(() => null);
      const parsed = LocalStartRunRequestSchema.safeParse(body);
      if (!parsed.success) {
        return errorReply({ context: c, status: 400, message: INVALID_URL_MESSAGE });
      }
      const { url, ownershipConfirmed } = parsed.data;
      const targetMode = targetModeForUrl(url);
      if (targetMode === "public" && !ownershipConfirmed) {
        return errorReply({ context: c, status: 400, message: OWNERSHIP_MESSAGE });
      }
      const firstLoad = await checkLoad({ appUrl: url });
      if (firstLoad.kind === "blocked") {
        return errorReply({ context: c, status: 422, message: BOT_PROTECTION_MESSAGE });
      }
      if (firstLoad.kind === "unreachable") {
        return errorReply({
          context: c,
          status: 502,
          message: `Could not reach ${new URL(url).host}: ${firstLoad.reason}`,
        });
      }
      const started = startRun({ appUrl: url, targetMode });
      // The run owns the flag from here: it clears when the run settles, not when this response ends.
      handedOff = true;
      void started
        .catch((error: unknown) => console.error(`The dashboard run failed: ${messageOf(error)}`))
        .finally(() => {
          runStarting = false;
        });
      return c.json(LocalStartRunAcceptedSchema.parse({ status: "started", targetMode }), 202);
    } finally {
      if (!handedOff) {
        runStarting = false;
      }
    }
  });

  return controller;
}
