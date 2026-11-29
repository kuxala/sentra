import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BOT_PROTECTION_MESSAGE,
  LocalRunErrorSchema,
  LocalStartRunAcceptedSchema,
} from "@sentra/contracts";
import type { Hono } from "hono";
import type { FirstLoadResult } from "../commands/live-site";
import { createLocalRunController } from "./local-run.controller";
import type { StartLocalRunParams } from "./local-run.controller";

/**
 * The endpoint is driven through Hono's `app.request`, with the run and the first load injected: no
 * browser, no app and no network. Every case is one decision of the controller.
 */

const LOCAL_URL = "http://localhost:3000";
const PUBLIC_URL = "https://example.com";

interface PostRunParams {
  app: Hono;
  body: unknown;
}

function postRun({ app, body }: PostRunParams): Promise<Response> {
  return Promise.resolve(
    app.request("/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

/** The released flag lives in the module; a test that started a run waits for it to settle. */
function flush(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

function okLoad(): Promise<FirstLoadResult> {
  return Promise.resolve({ kind: "ok", status: 200, title: "Demo shop" });
}

function noStart(): Promise<void> {
  throw new Error("startRun must not be called");
}

describe("local run controller: capability", () => {
  it("announces that this dashboard can start runs", async () => {
    const app = createLocalRunController({ startRun: noStart });
    const response = await app.request("/capability");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { canStartRuns: true });
  });
});

describe("local run controller: invalid requests", () => {
  it("rejects a non-http URL with the plain message", async () => {
    const app = createLocalRunController({ startRun: noStart });
    const response = await postRun({ app, body: { url: "ftp://example.com", ownershipConfirmed: true } });
    assert.equal(response.status, 400);
    assert.equal(LocalRunErrorSchema.parse(await response.json()).error, "Enter an http or https URL.");
  });

  it("asks for ownership before a public host is read", async () => {
    let checked = false;
    const app = createLocalRunController({
      startRun: noStart,
      checkLoad: async () => {
        checked = true;
        return { kind: "ok", status: 200, title: "Demo shop" };
      },
    });
    const response = await postRun({ app, body: { url: PUBLIC_URL, ownershipConfirmed: false } });
    assert.equal(response.status, 400);
    assert.equal(
      LocalRunErrorSchema.parse(await response.json()).error,
      "Confirm that you own this site or have permission to test it.",
    );
    assert.equal(checked, false);
  });
});

describe("local run controller: first load", () => {
  it("refuses a bot wall with 422 and starts nothing", async () => {
    const app = createLocalRunController({
      startRun: noStart,
      checkLoad: async () => ({ kind: "blocked" }),
    });
    const response = await postRun({ app, body: { url: PUBLIC_URL, ownershipConfirmed: true } });
    assert.equal(response.status, 422);
    assert.equal(LocalRunErrorSchema.parse(await response.json()).error, BOT_PROTECTION_MESSAGE);
  });

  it("reports an unreachable host with 502 and the reason", async () => {
    const app = createLocalRunController({
      startRun: noStart,
      checkLoad: async () => ({ kind: "unreachable", reason: "ECONNREFUSED" }),
    });
    const response = await postRun({ app, body: { url: PUBLIC_URL, ownershipConfirmed: true } });
    assert.equal(response.status, 502);
    assert.equal(
      LocalRunErrorSchema.parse(await response.json()).error,
      "Could not reach example.com: ECONNREFUSED",
    );
  });
});

describe("local run controller: starting a run", () => {
  it("starts a public run once ownership is confirmed", async () => {
    const started: StartLocalRunParams[] = [];
    const app = createLocalRunController({
      startRun: async (params) => {
        started.push(params);
      },
      checkLoad: okLoad,
    });
    const response = await postRun({ app, body: { url: PUBLIC_URL, ownershipConfirmed: true } });
    assert.equal(response.status, 202);
    assert.deepEqual(LocalStartRunAcceptedSchema.parse(await response.json()), {
      status: "started",
      targetMode: "public",
    });
    assert.deepEqual(started, [{ appUrl: PUBLIC_URL, targetMode: "public" }]);
    await flush();
  });

  it("starts a localhost run without the ownership checkbox", async () => {
    const started: StartLocalRunParams[] = [];
    const app = createLocalRunController({
      startRun: async (params) => {
        started.push(params);
      },
      checkLoad: okLoad,
    });
    const response = await postRun({ app, body: { url: LOCAL_URL, ownershipConfirmed: false } });
    assert.equal(response.status, 202);
    assert.deepEqual(LocalStartRunAcceptedSchema.parse(await response.json()), {
      status: "started",
      targetMode: "local",
    });
    assert.deepEqual(started, [{ appUrl: LOCAL_URL, targetMode: "local" }]);
    await flush();
  });

  it("answers 409 to the second of two concurrent requests", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: StartLocalRunParams[] = [];
    const app = createLocalRunController({
      startRun: async (params) => {
        started.push(params);
        await gate;
      },
      checkLoad: okLoad,
    });
    const body = { url: LOCAL_URL, ownershipConfirmed: false };
    const [first, second] = await Promise.all([postRun({ app, body }), postRun({ app, body })]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [202, 409]);
    assert.equal(started.length, 1);
    const rejected = first.status === 409 ? first : second;
    assert.equal(LocalRunErrorSchema.parse(await rejected.json()).error, "A run is already starting.");
    release();
    await flush();
  });
});
