import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { startLocalVisionServer } from "./server";
import type { LocalVisionServer, LocalVisionServerLogger, LocalVisionServerOptions, LocalVisionServerResult } from "./server";

/**
 * These tests never touch llama.cpp. Each "binary" is a small Node script written to a temp
 * directory and executed through its `#!/usr/bin/env node` shebang, so the POSIX-only cases are
 * skipped on Windows. Everything talks to 127.0.0.1 and nothing waits longer than a few seconds.
 */

const IS_WINDOWS = process.platform === "win32";
const POSIX_ONLY = IS_WINDOWS ? "uses a POSIX shebang executable" : false;

const HEALTHY_SERVER_SCRIPT = `#!/usr/bin/env node
import { createServer } from "node:http";

const portFlag = process.argv.indexOf("--port");
const port = portFlag === -1 ? 0 : Number(process.argv[portFlag + 1]);

const server = createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"status":"ok"}');
    return;
  }
  response.writeHead(404);
  response.end();
});

server.listen(port, "127.0.0.1");

function stop() {
  server.closeAllConnections();
  server.close(() => process.exit(0));
}

process.on("SIGTERM", stop);
process.on("SIGINT", stop);
`;

const EXIT_IMMEDIATELY_SCRIPT = `#!/usr/bin/env node
console.error("fatal: no model file");
process.exit(3);
`;

const servers: LocalVisionServer[] = [];
const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(async (server) => {
      await server.stop();
    }),
  );
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function writeFakeBinary({ script }: { script: string }): string {
  const directory = mkdtempSync(join(tmpdir(), "sentra-local-vision-server-"));
  tempDirectories.push(directory);
  const path = join(directory, "llama-server");
  writeFileSync(path, script, { encoding: "utf8" });
  chmodSync(path, 0o755);
  return path;
}

function readyServer({ result }: { result: LocalVisionServerResult }): LocalVisionServer {
  if (result.kind !== "ready") {
    assert.fail(`expected a running server, got unavailable: ${result.reason}`);
  }
  servers.push(result.server);
  return result.server;
}

function unavailableReason({ result }: { result: LocalVisionServerResult }): string {
  if (result.kind !== "unavailable") {
    assert.fail(`expected an unavailable result, got a server at ${result.server.url}`);
  }
  return result.reason;
}

function startOptions({ binaryPath, log }: { binaryPath: string; log?: LocalVisionServerLogger }): LocalVisionServerOptions {
  return {
    binaryPath,
    modelPath: join(tmpdir(), "sentra-test-model.gguf"),
    projectorPath: join(tmpdir(), "sentra-test-mmproj.gguf"),
    healthTimeoutMs: 10_000,
    healthPollIntervalMs: 50,
    stopGraceMs: 2_000,
    ...(log === undefined ? {} : { log }),
  };
}

describe("startLocalVisionServer", () => {
  it("starts on a loopback URL, answers health and stops idempotently", { skip: POSIX_ONLY }, async () => {
    const binaryPath = writeFakeBinary({ script: HEALTHY_SERVER_SCRIPT });
    const lines: string[] = [];

    const server = readyServer({
      result: await startLocalVisionServer(startOptions({ binaryPath, log: (line) => lines.push(line) })),
    });

    assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d{2,5}$/);
    assert.equal(server.url, `http://127.0.0.1:${server.port}`);
    assert.ok(server.process.pid !== undefined);
    assert.ok(lineFor({ lines, startsWith: "starting vision server on 127.0.0.1:" }) !== null);
    assert.ok(lineFor({ lines, startsWith: `vision server listening on ${server.url}` }) !== null);

    const health = await fetch(`${server.url}/health`);
    assert.equal(health.status, 200);
    await health.arrayBuffer();

    await server.stop();
    await server.stop();

    assert.ok(server.process.exitCode !== null || server.process.signalCode !== null, "the server process is still running");
    assert.ok(lineFor({ lines, startsWith: "stopping vision server on" }) !== null);
  });

  it("reuses the server that is already running", { skip: POSIX_ONLY }, async () => {
    const binaryPath = writeFakeBinary({ script: HEALTHY_SERVER_SCRIPT });
    const lines: string[] = [];
    const log: LocalVisionServerLogger = (line) => lines.push(line);

    const first = readyServer({ result: await startLocalVisionServer(startOptions({ binaryPath, log })) });
    const second = readyServer({ result: await startLocalVisionServer(startOptions({ binaryPath, log })) });

    assert.equal(second, first);
    assert.equal(second.process.pid, first.process.pid);
    assert.equal(lines.filter((line) => line.startsWith("starting vision server on")).length, 1);

    await first.stop();
  });

  it("starts a fresh server when the running one died", { skip: POSIX_ONLY }, async () => {
    const binaryPath = writeFakeBinary({ script: HEALTHY_SERVER_SCRIPT });

    const first = readyServer({ result: await startLocalVisionServer(startOptions({ binaryPath })) });
    const deadPid = first.process.pid;
    first.process.kill("SIGKILL");
    await new Promise<void>((resolve) => {
      first.process.once("exit", () => {
        resolve();
      });
    });

    const second = readyServer({ result: await startLocalVisionServer(startOptions({ binaryPath })) });

    assert.notEqual(second.process.pid, deadPid);
    assert.notEqual(second, first);
    assert.equal(second.url, `http://127.0.0.1:${second.port}`);

    await second.stop();
  });

  it("returns unavailable when the binary exits immediately", { skip: POSIX_ONLY }, async () => {    const binaryPath = writeFakeBinary({ script: EXIT_IMMEDIATELY_SCRIPT });
    const startedAt = Date.now();

    const reason = unavailableReason({
      result: await startLocalVisionServer({ ...startOptions({ binaryPath }), healthTimeoutMs: 5_000 }),
    });

    assert.match(reason, /exited early \(code 3/);
    assert.match(reason, /fatal: no model file/);
    assert.ok(Date.now() - startedAt < 5_000);
  });

  it("stops on Ctrl-C without re-raising it when the host CLI handles the signal", { skip: POSIX_ONLY }, async () => {
    const binaryPath = writeFakeBinary({ script: HEALTHY_SERVER_SCRIPT });
    const server = readyServer({ result: await startLocalVisionServer(startOptions({ binaryPath })) });
    const selfSignals: (string | number | undefined)[] = [];
    const realKill = process.kill.bind(process);
    process.kill = (pid: number, signal?: string | number): true => {
      if (pid === process.pid) {
        selfSignals.push(signal);
        return true;
      }
      return realKill(pid, signal);
    };
    // Like the CLI's `waitForStopSignal`: the host listener removes itself as soon as it runs.
    const hostListener = (): void => {
      process.off("SIGINT", hostListener);
    };
    process.on("SIGINT", hostListener);
    try {
      process.emit("SIGINT", "SIGINT");
      await server.stop();
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.kill = realKill;
      process.off("SIGINT", hostListener);
    }

    assert.ok(server.process.exitCode !== null || server.process.signalCode !== null, "the server process is still running");
    assert.deepEqual(selfSignals, []);
  });

  it("returns unavailable when health never comes up, and does not leak the process", { skip: POSIX_ONLY }, async () => {
    const markerDirectory = mkdtempSync(join(tmpdir(), "sentra-local-vision-server-"));
    tempDirectories.push(markerDirectory);
    const marker = join(markerDirectory, "stopped");
    const binaryPath = writeFakeBinary({
      script: `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

process.on("SIGTERM", () => {
  writeFileSync(${JSON.stringify(marker)}, "stopped");
  process.exit(0);
});

await sleep(30_000);
`,
    });

    const reason = unavailableReason({
      result: await startLocalVisionServer({
        ...startOptions({ binaryPath }),
        healthTimeoutMs: 600,
        healthPollIntervalMs: 50,
        stopGraceMs: 2_000,
      }),
    });

    assert.match(reason, /did not become healthy within 600 ms/);
    assert.ok(existsSync(marker), "the unhealthy server was left running");
  });

  it("returns unavailable for an unsupported platform without spawning anything", { skip: POSIX_ONLY }, async () => {
    const binaryPath = writeFakeBinary({ script: HEALTHY_SERVER_SCRIPT });
    const lines: string[] = [];

    const reason = unavailableReason({
      result: await startLocalVisionServer({
        ...startOptions({ binaryPath, log: (line) => lines.push(line) }),
        target: { os: "freebsd", arch: "x64" },
      }),
    });

    assert.match(reason, /not available on freebsd-x64/);
    assert.equal(lineFor({ lines, startsWith: "starting vision server on" }), null);
  });

  it("returns unavailable when the binary is missing", async () => {
    const reason = unavailableReason({
      result: await startLocalVisionServer({
        ...startOptions({ binaryPath: join(tmpdir(), "sentra-missing-llama-server") }),
      }),
    });

    assert.match(reason, /binary is missing/);
  });
});

function lineFor({ lines, startsWith }: { lines: string[]; startsWith: string }): string | null {
  return lines.find((line) => line.startsWith(startsWith)) ?? null;
}
