import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CacheStatus, CachedArtifact, LocalVisionArtifact, LocalVisionManifest } from "@sentra/local-vision";
import { LocalVisionManifestSchema } from "@sentra/contracts";
import type { HandTestFile } from "@sentra/contracts";
import { createModelProgress } from "../commands/model";
import type { CreateModelProgressParams } from "../commands/model";
import { ensureVision, readHealedSteps, readHealingGaps, testsNeedVision } from "./ensure-vision";
import type { VisionDeps, VisionServerResult, VisionSetup } from "./ensure-vision";

/**
 * The Decision 7 table, with the P3 functions injected: no download, no cache folder and no server
 * process in any of these tests.
 */

const SHA256 = "0".repeat(64);
const ROOT_DIR = "/tmp/sentra-model-test";
const VISION_URL = "http://127.0.0.1:51234";
const PLATFORM = { platform: "darwin" as NodeJS.Platform, arch: "arm64" };

const SERVER: LocalVisionArtifact = {
  kind: "server",
  platform: "darwin-arm64",
  url: "https://example.invalid/llama-server.zip",
  sizeBytes: 48_000,
  sha256: SHA256,
  archivePath: "llama-server",
};
const MODEL: LocalVisionArtifact = {
  kind: "model",
  platform: "any",
  url: "https://example.invalid/model.gguf",
  sizeBytes: 1_000,
  sha256: SHA256,
  archivePath: null,
};
const PROJECTOR: LocalVisionArtifact = {
  kind: "projector",
  platform: "any",
  url: "https://example.invalid/mmproj.gguf",
  sizeBytes: 500,
  sha256: SHA256,
  archivePath: null,
};

const MANIFEST: LocalVisionManifest = LocalVisionManifestSchema.parse({
  modelLabel: "test model",
  llamaBuild: "test build",
  artifacts: [SERVER, MODEL, PROJECTOR],
});

const PLAIN_TEST: HandTestFile = {
  name: "FN-PLAIN",
  profiles: ["desktop-baseline"],
  steps: [{ open: "/" }, { click: "buy" }, { clickText: "Place order" }, { type: "email", text: "a@b.c" }, { press: "Enter" }, { expect: "Thanks" }],
};

const CLICK_ON_TEST: HandTestFile = {
  name: "FN-PLAINON",
  profiles: ["desktop-baseline"],
  steps: [{ open: "/" }, { clickOn: "the green Place order button" }],
};

interface RunContext {
  result: VisionSetup;
  downloads: LocalVisionArtifact[];
  starts: number;
}

interface RunParams {
  tests: readonly HandTestFile[];
  localModel?: "auto" | "off";
  noAi?: boolean;
  deps: VisionDeps;
}

async function run({ tests, localModel = "auto", noAi, deps }: RunParams): Promise<RunContext> {
  const downloads: LocalVisionArtifact[] = [];
  let starts = 0;
  const startServer = deps.startServer;
  const download = deps.download;
  const result = await ensureVision({
    tests,
    localModel,
    noAi,
    deps: {
      manifest: MANIFEST,
      ...PLATFORM,
      ...deps,
      isTerminal: false,
      stdout: () => undefined,
      log: () => undefined,
      download: async (params) => {
        downloads.push(params.artifact);
        assert.ok(download !== undefined);
        return download(params);
      },
      startServer: async (options): Promise<VisionServerResult> => {
        starts += 1;
        assert.ok(startServer !== undefined);
        return startServer(options);
      },
    },
  });
  return { result, downloads, starts };
}

function cached({ artifact, path, executablePath }: { artifact: LocalVisionArtifact; path: string; executablePath: string | null }): CachedArtifact {
  return { artifact, path, executablePath, state: "installed", bytesOnDisk: artifact.sizeBytes };
}

function installedCache(): CacheStatus {
  return {
    rootDir: ROOT_DIR,
    source: "platform",
    state: "installed",
    bytesUsed: SERVER.sizeBytes + MODEL.sizeBytes + PROJECTOR.sizeBytes,
    artifacts: [
      cached({ artifact: SERVER, path: `${ROOT_DIR}/llama-server-darwin-arm64`, executablePath: `${ROOT_DIR}/llama-server-darwin-arm64/llama-server` }),
      cached({ artifact: MODEL, path: `${ROOT_DIR}/model.gguf`, executablePath: null }),
      cached({ artifact: PROJECTOR, path: `${ROOT_DIR}/mmproj.gguf`, executablePath: null }),
    ],
  };
}

function missingCache(): CacheStatus {
  const entries = [SERVER, MODEL, PROJECTOR].map(
    (artifact): CachedArtifact => ({
      artifact,
      path: `${ROOT_DIR}/${artifact.kind}`,
      executablePath: null,
      state: "missing",
      bytesOnDisk: 0,
    }),
  );
  return { rootDir: ROOT_DIR, source: "platform", state: "missing", bytesUsed: 0, artifacts: entries };
}

function readyServer(): VisionServerResult {
  return { kind: "ready", server: { url: VISION_URL, stop: async () => undefined } };
}

const NEVER_STARTED = 0;

/** One valid `steps.jsonl` line; the healing field is what the readers under test vary. */
const LOGGED_STEP = {
  runId: "local-101010",
  sessionId: "sess-1",
  agent: "functional",
  engine: "chromium",
  profile: { id: "desktop-baseline", revision: 1, resolvedHash: "hash" },
  scenarioId: "FN-CART",
  executionKey: "FN-CART-DB",
  conditions: [],
  conditionEventIds: [],
  errors: [],
  scenarioKey: "FN-CART-DB",
  purpose: "test",
  attemptId: "FN-CART-DB-a1",
  targetInstance: "dev",
  currentUrl: "http://localhost:5173/cart",
  transportUrl: "http://localhost:5173/cart",
  navigationSucceeded: true,
  stepIndex: 1,
  timestamp: "2026-11-29T10:00:00.000Z",
  actionKind: "click",
  instruction: "Click checkout",
  target: { by: "described", value: "the checkout button" },
  viewport: { width: 1440, height: 900 },
  clickPoint: null,
  modelLabel: null,
  expectationMet: null,
  screenshot: { status: "captured", path: "step1.png" },
  durationMs: 12,
  inputTokens: null,
  outputTokens: null,
  costUsd: null,
  inRepro: false,
  errorText: null,
};

describe("ensureVision: Decision 7", () => {
  it("downloads nothing and starts nothing for a plain run without a cached model", async () => {
    const context = await run({
      tests: [PLAIN_TEST],
      deps: {
        readCache: async () => missingCache(),
        download: async () => {
          throw new Error("download must not run");
        },
        startServer: async () => {
          throw new Error("server must not start");
        },
      },
    });

    assert.equal(context.result.kind, "unavailable");
    assert.equal(context.result.kind === "unavailable" ? context.result.reason : null, "not-installed");
    assert.equal(context.result.notice, null);
    assert.equal(context.downloads.length, 0);
    assert.equal(context.starts, NEVER_STARTED);
  });

  it("installs the model for a clickOn step, then starts the server", async () => {
    const context = await run({
      tests: [CLICK_ON_TEST],
      deps: {
        readCache: async () => missingCache(),
        download: async ({ artifact, rootDir }) => ({
          kind: "installed",
          artifact,
          path: `${rootDir}/${artifact.kind}`,
          executablePath: artifact.kind === "server" ? `${rootDir}/${artifact.kind}/llama-server` : null,
          receivedBytes: artifact.sizeBytes,
          resumedFromBytes: 0,
          quarantineNotice: null,
        }),
        startServer: async () => readyServer(),
      },
    });

    assert.equal(context.result.kind, "ready");
    assert.equal(context.result.kind === "ready" ? context.result.url : null, VISION_URL);
    assert.deepEqual(context.downloads.map((artifact) => artifact.kind), ["server", "model", "projector"]);
    assert.equal(context.starts, 1);
    assert.equal(context.result.notice, `Vision model: ready on ${VISION_URL}`);
  });

  it("starts the cached model at run start without downloading", async () => {
    const context = await run({
      tests: [PLAIN_TEST],
      deps: {
        readCache: async () => installedCache(),
        download: async () => {
          throw new Error("download must not run");
        },
        startServer: async () => readyServer(),
      },
    });

    assert.equal(context.result.kind, "ready");
    assert.equal(context.downloads.length, 0);
    assert.equal(context.starts, 1);
  });

  it("records off for --no-ai", async () => {
    const context = await run({
      tests: [CLICK_ON_TEST],
      noAi: true,
      deps: {
        readCache: async () => {
          throw new Error("the cache must not be read when AI is off");
        },
        download: async () => {
          throw new Error("download must not run");
        },
        startServer: async () => {
          throw new Error("server must not start");
        },
      },
    });

    assert.equal(context.result.kind, "unavailable");
    assert.equal(context.result.kind === "unavailable" ? context.result.reason : null, "off");
    assert.equal(context.result.notice, null);
  });

  it("records off for ai.localModel: off", async () => {
    const context = await run({
      tests: [CLICK_ON_TEST],
      localModel: "off",
      deps: {
        readCache: async () => {
          throw new Error("the cache must not be read when AI is off");
        },
        download: async () => {
          throw new Error("download must not run");
        },
        startServer: async () => {
          throw new Error("server must not start");
        },
      },
    });

    assert.equal(context.result.kind, "unavailable");
    assert.equal(context.result.kind === "unavailable" ? context.result.reason : null, "off");
  });

  it("records unsupported-platform when the machine has no build", async () => {
    const context = await run({
      tests: [CLICK_ON_TEST],
      deps: {
        platform: "linux",
        arch: "arm64",
        readCache: async () => {
          throw new Error("an unsupported machine has no cache to read");
        },
        download: async () => {
          throw new Error("download must not run");
        },
        startServer: async () => {
          throw new Error("server must not start");
        },
      },
    });

    assert.equal(context.result.kind, "unavailable");
    assert.equal(context.result.kind === "unavailable" ? context.result.reason : null, "unsupported-platform");
    assert.equal(context.result.notice, "Vision model: no build for linux-arm64");
  });

  it("records server-failed when the server does not become ready", async () => {
    const context = await run({
      tests: [CLICK_ON_TEST],
      deps: {
        readCache: async () => installedCache(),
        download: async () => {
          throw new Error("download must not run");
        },
        startServer: async () => ({ kind: "unavailable", reason: "could not bind a free port" }),
      },
    });

    assert.equal(context.result.kind, "unavailable");
    assert.equal(context.result.kind === "unavailable" ? context.result.reason : null, "server-failed");
    assert.match(context.result.notice ?? "", /the server did not start: could not bind a free port/);
  });
});

describe("testsNeedVision", () => {
  it("finds a clickOn step among plain steps and across several test files", () => {
    assert.equal(testsNeedVision({ tests: [PLAIN_TEST] }), false);
    assert.equal(testsNeedVision({ tests: [PLAIN_TEST, CLICK_ON_TEST] }), true);
  });

  it("finds a clickOn step in a test whose plain steps come first", () => {
    const mixed: HandTestFile = {
      name: "FN-MIXED",
      profiles: ["desktop-baseline", "mobile-layout"],
      steps: [{ open: "/cart" }, { click: "checkout" }, { clickOn: "the coupon field" }, { expect: "Coupon" }],
    };
    assert.equal(testsNeedVision({ tests: [mixed] }), true);
  });

  it("does not need the model for an empty test list", () => {
    assert.equal(testsNeedVision({ tests: [] }), false);
  });
});

describe("readHealingGaps", () => {
  const step = LOGGED_STEP;

  it("collects only unavailable healing outcomes, once per key and target", () => {
    const healing = {
      outcome: "unavailable",
      trigger: "click-on",
      originalTarget: "the checkout button",
      instruction: "",
      clickPoint: null,
      modelLabel: "none",
      durationMs: 0,
      note: "not installed",
    };
    const gaps = readHealingGaps({
      runFolder: "/repo/.sentra/runs/local-101010",
      readSteps: () => [
        { ...step, healing },
        { ...step, healing },
        { ...step, healing: { ...healing, outcome: "healed", clickPoint: { x: 10, y: 20 } } },
        { ...step, scenarioKey: null, executionKey: null, healing },
        { ...step, healing: { outcome: "healed" } },
      ],
    });

    assert.deepEqual(gaps, [{ scenarioKey: "FN-CART-DB", target: "the checkout button" }]);
  });

  it("returns no hint when the step log is missing", () => {
    assert.deepEqual(
      readHealingGaps({
        runFolder: "/repo/.sentra/runs/local-101010",
        readSteps: () => {
          throw new Error("ENOENT");
        },
      }),
      [],
    );
  });
});

describe("readHealedSteps", () => {
  const healed = {
    outcome: "healed",
    trigger: "click-on",
    originalTarget: "the checkout button",
    instruction: "",
    clickPoint: { x: 10, y: 20 },
    modelLabel: "ui-venus",
    durationMs: 40,
    note: null,
  };

  it("collects healed outcomes only, once per key and target", () => {
    const steps = readHealedSteps({
      runFolder: "/repo/.sentra/runs/local-101010",
      readSteps: () => [
        { ...LOGGED_STEP, healing: healed },
        { ...LOGGED_STEP, healing: healed },
        { ...LOGGED_STEP, scenarioKey: "FN-CART-MB", executionKey: "FN-CART-MB", healing: { ...healed, originalTarget: "the size picker" } },
        { ...LOGGED_STEP, healing: { ...healed, outcome: "unavailable", clickPoint: null } },
        { ...LOGGED_STEP, healing: { ...healed, outcome: "skipped", clickPoint: null } },
        { ...LOGGED_STEP, healing: undefined },
        { ...LOGGED_STEP, scenarioKey: null, executionKey: null, healing: healed },
      ],
    });

    assert.deepEqual(steps, [
      { scenarioKey: "FN-CART-DB", target: "the checkout button" },
      { scenarioKey: "FN-CART-MB", target: "the size picker" },
    ]);
  });

  it("returns an empty list when the step log is missing", () => {
    assert.deepEqual(
      readHealedSteps({
        runFolder: "/repo/.sentra/runs/local-101010",
        readSteps: () => {
          throw new Error("ENOENT");
        },
      }),
      [],
    );
  });
});

describe("install progress", () => {
  const TOTAL_BYTES = SERVER.sizeBytes + MODEL.sizeBytes + PROJECTOR.sizeBytes;

  it("uses the shared model progress line and forwards every artifact's bytes", async () => {
    const lines: string[] = [];
    const updates: number[] = [];
    const factoryCalls: CreateModelProgressParams[] = [];
    let finished = 0;

    const result = await ensureVision({
      tests: [CLICK_ON_TEST],
      localModel: "auto",
      deps: {
        manifest: MANIFEST,
        ...PLATFORM,
        isTerminal: false,
        stdout: (text) => lines.push(text),
        log: () => undefined,
        readCache: async () => missingCache(),
        progress: (params) => {
          factoryCalls.push(params);
          const inner = createModelProgress(params);
          return {
            update: (receivedBytes) => {
              updates.push(receivedBytes);
              inner.update(receivedBytes);
            },
            finish: () => {
              finished += 1;
              inner.finish();
            },
            stop: inner.stop,
          };
        },
        download: async ({ artifact, rootDir, onProgress }) => {
          onProgress?.({
            artifact,
            receivedBytes: artifact.sizeBytes / 2,
            totalBytes: artifact.sizeBytes,
            phase: "downloading",
          });
          return {
            kind: "installed",
            artifact,
            path: `${rootDir}/${artifact.kind}`,
            executablePath: artifact.kind === "server" ? `${rootDir}/${artifact.kind}/llama-server` : null,
            receivedBytes: artifact.sizeBytes,
            resumedFromBytes: 0,
            quarantineNotice: null,
          };
        },
        startServer: async () => readyServer(),
      },
    });

    assert.equal(result.kind, "ready");
    assert.equal(factoryCalls.length, 1);
    assert.equal(factoryCalls[0]?.totalBytes, TOTAL_BYTES);
    assert.equal(factoryCalls[0]?.isTerminal, false);
    assert.deepEqual(updates, [
      SERVER.sizeBytes / 2,
      SERVER.sizeBytes,
      SERVER.sizeBytes + MODEL.sizeBytes / 2,
      SERVER.sizeBytes + MODEL.sizeBytes,
      SERVER.sizeBytes + MODEL.sizeBytes + PROJECTOR.sizeBytes / 2,
      TOTAL_BYTES,
    ]);
    assert.equal(finished, 1);
    // The shared renderer's own non-TTY line: one per 10% step, then 100%.
    assert.deepEqual(lines, ["Vision model: 40%\n", "Vision model: 90%\n", "Vision model: 100%\n"]);
  });
});
