import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RunMode, RunnerRequest, TargetMode } from "@sentra/contracts";
import { findMissingChromium } from "../browser/local-browser";
import { validateInitRequest } from "./preflight";

type RunInitRequest = Extract<RunnerRequest, { command: "run init" }>;

interface InitRequestOverrides {
  appUrl?: string;
  targetMode?: TargetMode;
  allowWrites?: boolean;
  startCommand?: string;
  mode?: RunMode;
  requestedBrowserSlots?: number;
}

function initRequest(overrides: InitRequestOverrides = {}): RunInitRequest {
  return {
    command: "run init",
    name: "public-url",
    appUrl: "http://127.0.0.1:5173",
    repoPath: "/repo",
    startCommand: "npm run dev -- --port {port}",
    scope: { kind: "all" },
    mode: "report-only",
    agents: ["functional"],
    engines: ["chromium"],
    requestedBrowserSlots: 1,
    ...overrides,
  };
}

describe("run init target host", () => {
  it("denies a public hostname for a local run", () => {
    const result = validateInitRequest({ request: initRequest({ appUrl: "https://example.com:443" }) });
    assert.ok(!result.ok);
    assert.equal(result.error.code, "host-not-local");
    assert.equal(result.error.message, "Sentra only tests local apps");
  });

  it("allows a public hostname when the request asks for a public target", () => {
    const result = validateInitRequest({
      request: initRequest({
        appUrl: "https://example.com",
        targetMode: "public",
        startCommand: "",
        requestedBrowserSlots: 2,
      }),
    });
    assert.ok(result.ok);
    assert.equal(result.value.targetMode, "public");
    assert.equal(result.value.allowWrites, false);
    assert.equal(result.value.port, 0);
  });

  it("keeps the local default for a request without a target mode", () => {
    const result = validateInitRequest({ request: initRequest() });
    assert.ok(result.ok);
    assert.equal(result.value.targetMode, "local");
    assert.equal(result.value.port, 5173);
  });
});

describe("public target init rules", () => {
  const publicBase: InitRequestOverrides = {
    appUrl: "https://example.com",
    targetMode: "public",
    startCommand: "",
  };

  it("rejects a public target that is not report-only", () => {
    const result = validateInitRequest({ request: initRequest({ ...publicBase, mode: "fix" }) });
    assert.ok(!result.ok);
    assert.equal(result.error.code, "invalid-request");
    assert.match(result.error.message, /report-only/);
  });

  it("rejects more than two browser slots on a public target", () => {
    const result = validateInitRequest({ request: initRequest({ ...publicBase, requestedBrowserSlots: 3 }) });
    assert.ok(!result.ok);
    assert.equal(result.error.code, "invalid-request");
    assert.match(result.error.message, /two browser slots/);
  });

  it("rejects a public target that carries a start command", () => {
    const result = validateInitRequest({ request: initRequest({ ...publicBase, startCommand: "npm run dev" }) });
    assert.ok(!result.ok);
    assert.equal(result.error.code, "invalid-request");
    assert.match(result.error.message, /startCommand must be empty/);
  });
});

describe("local target init rules", () => {
  it("rejects a local target without a start command", () => {
    const result = validateInitRequest({ request: initRequest({ startCommand: "" }) });
    assert.ok(!result.ok);
    assert.equal(result.error.code, "invalid-request");
    assert.match(result.error.message, /start command/);
  });

  it("rejects a local target whose app URL has no explicit port", () => {
    const result = validateInitRequest({ request: initRequest({ appUrl: "http://127.0.0.1" }) });
    assert.ok(!result.ok);
    assert.equal(result.error.code, "invalid-request");
    assert.match(result.error.message, /explicit port/);
  });

  it("carries allowWrites through for a local run", () => {
    const result = validateInitRequest({ request: initRequest({ allowWrites: true }) });
    assert.ok(result.ok);
    assert.equal(result.value.allowWrites, true);
  });
});

describe("run init browser preflight", () => {
  const fullChromium = "/cache/ms-playwright/chromium-1255/chrome-mac-arm64/Chromium";
  const shellMarker = "/cache/ms-playwright/chromium_headless_shell-1255/INSTALLATION_COMPLETE";

  it("fails fast with the install command when the headless shell is missing", () => {
    const result = validateInitRequest({
      request: initRequest(),
      findMissingBrowser: (params) => findMissingChromium({ ...params, chromiumExecutablePath: fullChromium, pathExists: () => false }),
    });
    assert.ok(!result.ok);
    assert.equal(result.error.code, "browser-not-installed");
    assert.match(result.error.message, /not installed/);
    assert.ok(result.error.message.includes(shellMarker));
    assert.ok(result.error.message.includes("npm run install:browsers -w @sentra/runner"));
  });

  it("passes when the headless shell marker exists", () => {
    const result = validateInitRequest({
      request: initRequest(),
      findMissingBrowser: (params) => findMissingChromium({ ...params, chromiumExecutablePath: fullChromium, pathExists: (path) => path === shellMarker }),
    });
    assert.ok(result.ok);
  });

  it("checks the full Chromium executable for a headed run", () => {
    assert.equal(findMissingChromium({ headed: true, chromiumExecutablePath: fullChromium, pathExists: () => false }), fullChromium);
    assert.equal(findMissingChromium({ headed: true, chromiumExecutablePath: fullChromium, pathExists: () => true }), null);
  });
});
