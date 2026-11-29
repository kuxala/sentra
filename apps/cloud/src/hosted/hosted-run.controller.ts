import { extname } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { createRunFolderController, RunFolderRepository, RunFolderService } from "@sentra/api/public";
import { CloudFilePathSchema, CloudRunIdSchema } from "@sentra/contracts";
import type { CloudError, CloudRunMeta } from "@sentra/contracts";
import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import type { RunStorage } from "../storage/run-storage";

/**
 * The public, unauthenticated side of Sentra Cloud: the hosted dashboard (`/r/<cloudRunId>`), the
 * read-only API of one cloud run (`/api/c/<cloudRunId>/runs…`) and the uploaded artifacts (`/a/…`).
 *
 * Links are capability URLs: whoever holds the random id can view the run. An unknown, expired or
 * not-ready id answers exactly like any other one ("This run has expired", 404), so a response never
 * tells a caller that an id exists.
 *
 * The read model is `apps/api`'s run folders, built per request with `runsRoot` set to this cloud
 * run's `runs/` folder, so `GET /runs` lists that one run and never another tenant's.
 */

export interface CreateHostedRunControllerParams {
  storage: RunStorage;
  /** Built dashboard (`apps/main-fe/dist`): `index.html` plus `assets/`. */
  dashboardDir: string;
  now: () => Date;
}

/** Extensions an uploaded artifact may be served with. Anything else is a 404, never a download. */
const ARTIFACT_CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

/** Vite writes content-hashed names into `assets/`, so a file there never changes. */
const ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";

const EXPIRED_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>This run has expired</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d10;color:#e7e9ee;font:16px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:34rem;padding:2rem}
h1{margin:0 0 .75rem;font-size:1.5rem}
p{margin:0;color:#a9b0bd}
code{background:#171b21;border-radius:4px;padding:.1rem .3rem;color:#e7e9ee}
</style>
</head>
<body><main><h1>This run has expired</h1><p>Sentra keeps results for a short time. Push again or comment <code>@sentra test</code> to get a new run.</p></main></body>
</html>
`;

interface ReadyRunParams {
  storage: RunStorage;
  now: () => Date;
  /** Raw route parameter, validated here: never a path. */
  cloudRunId: string;
}

interface DashboardPageParams {
  context: Context;
  indexMiddleware: MiddlewareHandler;
  storage: RunStorage;
  now: () => Date;
}

interface DelegateParams {
  context: Context;
  storage: RunStorage;
  now: () => Date;
  cloudRunId: string;
}

interface ArtifactParams {
  context: Context;
  storage: RunStorage;
  now: () => Date;
  cloudRunId: string;
}

interface ArtifactHeadersParams {
  served: Response;
  contentType: string;
  isHtml: boolean;
}

interface SandboxHtmlParams {
  response: Response;
  /** Path the delegated read model was asked for; `.html` is HTML even without the content type. */
  path: string;
}

interface NotFoundParams {
  context: Context;
}

/** Middleware for `/r/<cloudRunId>` and `/r/<cloudRunId>/`: the same page either way. */
export function createHostedRunController({ storage, dashboardDir, now }: CreateHostedRunControllerParams): Hono {
  const controller = new Hono();
  const serveDashboardIndex = serveStatic({ root: dashboardDir, path: "index.html" });
  const serveDashboardFile = serveStatic({ root: dashboardDir });

  controller.get("/r/:cloudRunId", (c) =>
    serveDashboardPage({ context: c, indexMiddleware: serveDashboardIndex, storage, now }),
  );
  controller.get("/r/:cloudRunId/", (c) =>
    serveDashboardPage({ context: c, indexMiddleware: serveDashboardIndex, storage, now }),
  );

  // `GET /api/c/<cloudRunId>/runs` lists the one run of that cloud run; everything below it is the
  // regular run folder read model, built per request for this cloud run's `runs/` folder.
  controller.get("/api/c/:cloudRunId/runs", (c) =>
    delegateToReadModel({ context: c, storage, now, cloudRunId: c.req.param("cloudRunId") }),
  );
  controller.get("/api/c/:cloudRunId/runs/*", (c) =>
    delegateToReadModel({ context: c, storage, now, cloudRunId: c.req.param("cloudRunId") }),
  );

  controller.get("/a/:cloudRunId/*", (c) =>
    serveArtifact({ context: c, storage, now, cloudRunId: c.req.param("cloudRunId") }),
  );

  controller.get(
    "/assets/*",
    async (c, next) => {
      c.header("Cache-Control", ASSET_CACHE_CONTROL);
      c.header("X-Content-Type-Options", "nosniff");
      await next();
    },
    serveDashboardFile,
  );
  // Icons and any other file of the build; a path that is not a file falls through to the 404.
  controller.get(
    "/*",
    async (c, next) => {
      c.header("X-Content-Type-Options", "nosniff");
      await next();
    },
    serveDashboardFile,
  );

  return controller;
}

async function serveDashboardPage({ context, indexMiddleware, storage, now }: DashboardPageParams): Promise<Response> {
  const meta = await findReadyRun({ storage, now, cloudRunId: context.req.param("cloudRunId") ?? "" });
  if (meta === null) {
    return expiredPage({ context });
  }
  context.header("X-Content-Type-Options", "nosniff");
  const served = await indexMiddleware(context, async () => undefined);
  return served ?? context.notFound();
}

async function delegateToReadModel({ context, storage, now, cloudRunId }: DelegateParams): Promise<Response> {
  const meta = await findReadyRun({ storage, now, cloudRunId });
  if (meta === null) {
    return context.json({ error: "run_not_found" } satisfies CloudError, 404);
  }

  const runsRoot = await storage.localRunsRoot({ cloudRunId: meta.cloudRunId });
  const readModel = createRunFolderController(new RunFolderService(new RunFolderRepository({ runsRoot })));

  // The sub-app sees the run folder routes: `/` for the list, `/<localRunId>/…` below it.
  const prefix = `/api/c/${meta.cloudRunId}/runs`;
  const remainder = context.req.path.slice(prefix.length);
  const target = new URL(context.req.url);
  target.pathname = remainder.length === 0 ? "/" : remainder;
  const delegated = new Request(target, {
    method: context.req.method,
    headers: context.req.raw.headers,
    signal: context.req.raw.signal,
  });
  // `apps/api` serves run-area `.html` as an active page; uploaded HTML must never run on this origin.
  return sandboxHtml({ response: await readModel.fetch(delegated), path: remainder });
}

async function serveArtifact({ context, storage, now, cloudRunId }: ArtifactParams): Promise<Response> {
  const meta = await findReadyRun({ storage, now, cloudRunId });
  if (meta === null) {
    return artifactNotFound({ context });
  }

  const prefix = `/a/${meta.cloudRunId}/`;
  const parsedPath = CloudFilePathSchema.safeParse(context.req.path.slice(prefix.length));
  if (!parsedPath.success) {
    return artifactNotFound({ context });
  }
  const extension = extname(parsedPath.data).toLowerCase();
  const contentType = ARTIFACT_CONTENT_TYPES[extension];
  if (contentType === undefined) {
    return artifactNotFound({ context });
  }

  let absolutePath: string | null;
  try {
    absolutePath = await storage.resolveArtifact({ cloudRunId: meta.cloudRunId, path: parsedPath.data });
  } catch {
    // A path storage refuses (`unsafe_path`, a percent-encoded name) is not an artifact.
    return artifactNotFound({ context });
  }
  if (absolutePath === null) {
    return artifactNotFound({ context });
  }

  // `serveStatic` streams the file and answers HTTP range requests (used by the `.mp4` replay).
  const served = await serveStatic({ path: absolutePath })(context, async () => undefined);
  if (served === undefined) {
    return artifactNotFound({ context });
  }
  return new Response(served.body, {
    status: served.status,
    headers: artifactHeaders({ served, contentType, isHtml: extension === ".html" }),
  });
}

/** Uploaded HTML runs sandboxed with scripts only: it can never touch the dashboard's origin. */
function artifactHeaders({ served, contentType, isHtml }: ArtifactHeadersParams): Headers {
  const headers = new Headers(served.headers);
  headers.set("Content-Type", contentType);
  headers.set("X-Content-Type-Options", "nosniff");
  if (isHtml) {
    headers.set("Content-Security-Policy", "sandbox allow-scripts");
  }
  return headers;
}

/**
 * The read model serves run-area `.html` as an active page, so the same policy as `/a/` is applied
 * here: status, content type and body are kept, the document just runs in an opaque origin. HTML is
 * detected by content type as well as by extension, because the type decides how a browser runs it.
 */
function sandboxHtml({ response, path }: SandboxHtmlParams): Response {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html") && !path.toLowerCase().endsWith(".html")) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", "sandbox allow-scripts");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** The run when its id is valid, its meta exists, it is `ready` and it has not expired; otherwise null. */
async function findReadyRun({ storage, now, cloudRunId }: ReadyRunParams): Promise<CloudRunMeta | null> {
  const parsed = CloudRunIdSchema.safeParse(cloudRunId);
  if (!parsed.success) {
    return null;
  }
  const meta = await storage.readMeta({ cloudRunId: parsed.data });
  if (meta === null || meta.status !== "ready") {
    return null;
  }
  const expiresMs = Date.parse(meta.expiresAt);
  if (Number.isNaN(expiresMs) || expiresMs <= now().getTime()) {
    return null;
  }
  return meta;
}

function expiredPage({ context }: NotFoundParams): Response {
  context.header("X-Content-Type-Options", "nosniff");
  return context.html(EXPIRED_PAGE, 404);
}

function artifactNotFound({ context }: NotFoundParams): Response {
  return context.json({ error: "file_not_found" } satisfies CloudError, 404);
}
