import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { Hono } from "hono";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { RunFolderService } from "./run-folder.service";
import { isValidRunId } from "./run-id";

const POLL_INTERVAL_MS = 500;
const HEARTBEAT_INTERVAL_MS = 15_000;

const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

/** `Last-Event-ID` is the `seq` of the last event the client saw; anything else means "from the start". */
function parseLastEventId({ header }: { header: string | undefined }): number | null {
  if (header === undefined || !/^\d+$/.test(header)) {
    return null;
  }
  return Number(header);
}

/** Path after `/files/`, still percent-encoded in the URL, decoded here. null when malformed. */
function extractFilePath({ c, runId }: { c: Context; runId: string }): string | null {
  const pathname = new URL(c.req.url).pathname;
  const marker = `/${runId}/files/`;
  const index = pathname.indexOf(marker);
  if (index < 0) {
    return null;
  }
  try {
    return decodeURIComponent(pathname.slice(index + marker.length));
  } catch {
    return null;
  }
}

export function createRunFolderController(service: RunFolderService): Hono {
  const controller = new Hono();

  controller.get("/", async (c) => c.json(await service.list(), 200));

  controller.get("/:id", async (c) => {
    const runId = c.req.param("id");
    if (!isValidRunId(runId)) {
      return c.json({ error: "invalid_run_id" }, 400);
    }
    const detail = await service.get({ runId });
    if (detail === null) {
      return c.json({ error: "run_not_found" }, 404);
    }
    return c.json(detail, 200);
  });

  controller.get("/:id/events", async (c) => {
    const runId = c.req.param("id");
    if (!isValidRunId(runId)) {
      return c.json({ error: "invalid_run_id" }, 400);
    }
    const tail = await service.openEventTail({
      runId,
      afterSeq: parseLastEventId({ header: c.req.header("Last-Event-ID") }),
    });
    if (tail === null) {
      return c.json({ error: "run_not_found" }, 404);
    }
    return streamSSE(c, async (stream) => {
      let aborted = false;
      stream.onAbort(() => {
        aborted = true;
      });
      let lastWriteAt = Date.now();
      try {
        while (!aborted && !stream.aborted) {
          const { events, runItem } = await tail.poll();
          if (runItem !== null) {
            await stream.writeSSE({ event: "run", data: JSON.stringify(runItem) });
            lastWriteAt = Date.now();
          }
          for (const event of events) {
            await stream.writeSSE({ id: String(event.seq), data: JSON.stringify(event) });
            lastWriteAt = Date.now();
          }
          if (Date.now() - lastWriteAt >= HEARTBEAT_INTERVAL_MS) {
            await stream.write(": heartbeat\n\n");
            lastWriteAt = Date.now();
          }
          await stream.sleep(POLL_INTERVAL_MS);
        }
      } catch {
        // Write after the client went away: nothing left to do.
      }
    });
  });

  controller.get("/:id/files/*", async (c) => {
    const runId = c.req.param("id");
    if (!isValidRunId(runId)) {
      return c.json({ error: "invalid_run_id" }, 400);
    }
    const relativePath = extractFilePath({ c, runId });
    const contentType = CONTENT_TYPES[extname(relativePath ?? "").toLowerCase()];
    if (relativePath === null || contentType === undefined) {
      return c.json({ error: "file_not_found" }, 404);
    }
    const absolutePath = await service.resolveFile({ runId, relativePath });
    if (absolutePath === null) {
      return c.json({ error: "file_not_found" }, 404);
    }
    const content = await readFile(absolutePath);
    return c.body(new Uint8Array(content), 200, {
      "Content-Type": contentType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache",
    });
  });

  return controller;
}
