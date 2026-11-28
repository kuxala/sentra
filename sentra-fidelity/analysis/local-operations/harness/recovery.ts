/**
 * Controlled failure recovery on owned resources only: a page closed mid-execution, the owned browser
 * killed, and a run cancelled while a request is pending. No developer-owned process is touched.
 */
import type { Page } from "playwright";
import { BrowserPool } from "../../../../apps/runner/src/browser/pool";
import { getBuiltInProfile, freezeProfile } from "../../../../apps/runner/src/browser/profiles";
import { SessionManager } from "../../../../apps/runner/src/browser/session-manager";
import { startLocalChromium } from "../../../../apps/runner/src/browser/local-browser";
import {
  assertSubjectStable,
  browserChildren,
  digestOfTree,
  hostSnapshot,
  nowIso,
  round,
  sleep,
  startFixture,
  SUBJECT_PATHS,
  writeJson,
} from "./lib";
import type { FixtureInstance } from "./lib";

const REPS = 3;

interface ScenarioResult {
  scenario: "page-closed" | "browser-killed" | "cancel-pending-request";
  rep: number;
  checks: Array<{ name: string; pass: boolean; observed: string; expected: string }>;
  notes: string[];
}

async function scenarioPageClosed({ rep }: { rep: number }): Promise<ScenarioResult> {
  const checks: ScenarioResult["checks"] = [];
  const notes: string[] = [];
  const fixture = await startFixture({ seed: `recovery-page-${rep}` });
  const pool = new BrowserPool();
  const sessions = new SessionManager(pool);
  try {
    const profile = getBuiltInProfile("desktop-baseline");
    if (profile === undefined) {
      throw new Error("missing profile");
    }
    const session = await sessions.open({
      runId: null,
      attemptId: `recovery-page-${rep}`,
      executionKey: null,
      targetInstance: "dev",
      baseUrl: fixture.baseUrl,
      profile,
      fixture: { declared: false },
    });
    await session.page.goto(new URL("flow-a", fixture.baseUrl).href, { waitUntil: "load" });
    await session.page.close();
    const started = performance.now();
    let error: string | null = null;
    try {
      // Same path a command uses: the session manager closes it and runs its close hook.
      await sessions.close(session.sessionId);
    } catch (caught) {
      error = caught instanceof Error ? caught.message.split("\n")[0] ?? caught.name : String(caught);
    }
    const closeMs = performance.now() - started;
    checks.push({
      name: "close after an unexpected page close resolves within the action deadline",
      pass: error === null && closeMs < 10_000,
      observed: `error=${error ?? "none"} closeMs=${round(closeMs)}`,
      expected: "no error, < 10000 ms",
    });
    checks.push({
      name: "slot and context counters return to zero",
      pass: pool.stats().openContexts === 0 && sessions.count() === 0,
      observed: `openContexts=${pool.stats().openContexts} sessions=${sessions.count()}`,
      expected: "0 / 0",
    });
  } finally {
    await sessions.shutdown();
    await fixture.stop();
    const leftover = await browserChildren();
    checks.push({
      name: "no browser process survives shutdown",
      pass: leftover.length === 0,
      observed: `${leftover.length} left`,
      expected: "0",
    });
  }
  return { scenario: "page-closed", rep, checks, notes };
}

async function scenarioBrowserKilled({ rep }: { rep: number }): Promise<ScenarioResult> {
  const checks: ScenarioResult["checks"] = [];
  const notes: string[] = [];
  const fixture = await startFixture({ seed: `recovery-kill-${rep}` });
  const pool = new BrowserPool();
  const sessions = new SessionManager(pool);
  try {
    const profile = getBuiltInProfile("desktop-baseline");
    if (profile === undefined) {
      throw new Error("missing profile");
    }
    const session = await sessions.open({
      runId: null,
      attemptId: `recovery-kill-${rep}`,
      executionKey: null,
      targetInstance: "dev",
      baseUrl: fixture.baseUrl,
      profile,
      fixture: { declared: false },
    });
    await session.page.goto(new URL("flow-a", fixture.baseUrl).href, { waitUntil: "load" });
    const browsers = await browserChildren();
    if (browsers.length === 0) {
      throw new Error("no owned browser process found to kill");
    }
    const target = browsers[0];
    if (target === undefined) {
      throw new Error("no owned browser process found to kill");
    }
    process.kill(target.pid, "SIGKILL");
    await sleep({ ms: 300 });

    // An operation on the dead engine must fail, not hang.
    const started = performance.now();
    let operationError: string | null = null;
    try {
      await session.page.goto(new URL("flow", fixture.baseUrl).href, { waitUntil: "load", timeout: 5_000 });
    } catch (caught) {
      operationError = caught instanceof Error ? caught.name : String(caught);
    }
    const operationMs = performance.now() - started;
    checks.push({
      name: "in-flight work fails fast after the engine dies",
      pass: operationError !== null && operationMs < 10_000,
      observed: `error=${operationError ?? "none"} after ${round(operationMs)} ms`,
      expected: "an error within 10 000 ms (no hang)",
    });

    const closeStarted = performance.now();
    let closeError: string | null = null;
    try {
      await session.close();
    } catch (caught) {
      closeError = caught instanceof Error ? caught.message.split("\n")[0] ?? caught.name : String(caught);
    }
    const closeMs = performance.now() - closeStarted;
    notes.push(`session.close after engine death: error=${closeError ?? "none"} closeMs=${round(closeMs)} openContexts=${pool.stats().openContexts}`);
    checks.push({
      name: "slot is released even when the context cannot be closed",
      pass: pool.stats().openContexts === 0,
      observed: `openContexts=${pool.stats().openContexts}`,
      expected: "0",
    });
    checks.push({
      name: "session close reports instead of rejecting when the engine is gone",
      pass: closeError === null,
      observed: `error=${closeError ?? "none"}`,
      expected: "resolves so condition reset and summary are journaled",
    });

    // The pool must relaunch on the next request.
    const reopened = await sessions.open({
      runId: null,
      attemptId: `recovery-kill-${rep}-second`,
      executionKey: null,
      targetInstance: "dev",
      baseUrl: fixture.baseUrl,
      profile,
      fixture: { declared: false },
    });
    const page = reopened.page;
    const response = await page.goto(new URL("flow-a", fixture.baseUrl).href, { waitUntil: "load" });
    checks.push({
      name: "pool relaunches a browser and the next execution works",
      pass: response !== null && response.status() < 400 && pool.stats().engineBrowsersStarted === 2,
      observed: `status=${response?.status() ?? "none"} enginesStarted=${pool.stats().engineBrowsersStarted}`,
      expected: "load < 400 and enginesStarted=2",
    });
    await reopened.close();
  } finally {
    await sessions.shutdown();
    await fixture.stop();
    const leftover = await browserChildren();
    checks.push({
      name: "no browser process survives shutdown after a kill",
      pass: leftover.length === 0,
      observed: `${leftover.length} left`,
      expected: "0",
    });
  }
  return { scenario: "browser-killed", rep, checks, notes };
}

async function scenarioCancelPending({ rep }: { rep: number }): Promise<ScenarioResult> {
  const checks: ScenarioResult["checks"] = [];
  const notes: string[] = [];
  const fixture = await startFixture({ seed: `recovery-cancel-${rep}` });
  const pool = new BrowserPool();
  const sessions = new SessionManager(pool);
  let unhandled = 0;
  const onUnhandled = (): void => {
    unhandled += 1;
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    const slow = getBuiltInProfile("slow-connection");
    if (slow === undefined) {
      throw new Error("missing profile");
    }
    const session = await sessions.open({
      runId: null,
      attemptId: `recovery-cancel-${rep}`,
      executionKey: null,
      targetInstance: "dev",
      baseUrl: fixture.baseUrl,
      profile: slow,
      fixture: { declared: false },
    });
    // 2 MB at 1.5 Mbit/s: the request is still pending when close starts.
    const navigation: Promise<unknown> = session.page
      .goto(new URL("payload/2000000", fixture.baseUrl).href, { waitUntil: "load", timeout: 30_000 })
      .catch(() => undefined);
    await sleep({ ms: 400 });
    const started = performance.now();
    let closeError: string | null = null;
    try {
      await session.close();
    } catch (caught) {
      closeError = caught instanceof Error ? caught.message.split("\n")[0] ?? caught.name : String(caught);
    }
    const closeMs = performance.now() - started;
    await navigation;
    checks.push({
      name: "cancel during a pending request closes within the action deadline",
      pass: closeError === null && closeMs < 10_000,
      observed: `error=${closeError ?? "none"} closeMs=${round(closeMs)}`,
      expected: "no error, < 10000 ms",
    });
    await sleep({ ms: 300 });
    checks.push({
      name: "no unhandled rejection from the cancelled page",
      pass: unhandled === 0,
      observed: `${unhandled} unhandled rejection(s)`,
      expected: "0",
    });
    checks.push({
      name: "slot released after a cancelled execution",
      pass: pool.stats().openContexts === 0,
      observed: `openContexts=${pool.stats().openContexts}`,
      expected: "0",
    });

    const profile = getBuiltInProfile("desktop-baseline");
    if (profile === undefined) {
      throw new Error("missing profile");
    }
    const fresh = await sessions.open({
      runId: null,
      attemptId: `recovery-cancel-${rep}-fresh`,
      executionKey: null,
      targetInstance: "dev",
      baseUrl: fixture.baseUrl,
      profile,
      fixture: { declared: false },
    });
    const response = await fresh.page.goto(new URL("flow-a", fixture.baseUrl).href, { waitUntil: "load" });
    checks.push({
      name: "a clean execution succeeds afterwards on the same pool",
      pass: response !== null && response.status() < 400,
      observed: `status=${response?.status() ?? "none"}`,
      expected: "< 400",
    });
    await fresh.close();
  } finally {
    process.off("unhandledRejection", onUnhandled);
    await sessions.shutdown();
    await fixture.stop();
    const leftover = await browserChildren();
    checks.push({
      name: "no browser process survives shutdown after a cancel",
      pass: leftover.length === 0,
      observed: `${leftover.length} left`,
      expected: "0",
    });
  }
  return { scenario: "cancel-pending-request", rep, checks, notes };
}

async function main(): Promise<void> {
  const digests: Record<string, string> = {};
  for (const path of SUBJECT_PATHS) {
    digests[path] = digestOfTree({ paths: [path] });
  }
  const hostAtStart = await hostSnapshot();
  const results: ScenarioResult[] = [];
  for (let rep = 1; rep <= REPS; rep += 1) {
    results.push(await scenarioPageClosed({ rep }));
    await sleep({ ms: 300 });
    results.push(await scenarioBrowserKilled({ rep }));
    await sleep({ ms: 300 });
    results.push(await scenarioCancelPending({ rep }));
    await sleep({ ms: 300 });
  }
  assertSubjectStable({ expected: digests });
  const failed = results.flatMap((result) => result.checks.filter((check) => !check.pass).map((check) => ({ scenario: result.scenario, rep: result.rep, ...check })));
  const payload = {
    summary: {
      startedAt: nowIso(),
      endedAt: nowIso(),
      reps: REPS,
      hostAtStart,
      hostAtEnd: await hostSnapshot(),
      checks: results.flatMap((result) => result.checks.map((check) => ({ scenario: result.scenario, rep: result.rep, ...check }))),
      notes: results.flatMap((result) => result.notes.map((note) => ({ scenario: result.scenario, rep: result.rep, note }))),
      failed,
    },
    results,
  };
  const path = writeJson({ name: `recovery-${new Date().toISOString().replaceAll(":", "-")}.json`, value: payload });
  console.log(JSON.stringify({ path, failed }, null, 2));
}

process.on("unhandledRejection", (reason) => {
  console.error("unhandled rejection:", reason);
  process.exitCode = 1;
});

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
