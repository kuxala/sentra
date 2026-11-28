/**
 * Condition isolation on one shared browser process: normal and adverse profiles open together,
 * each in its own context. Every check reads an observable from inside the page (identity, latency,
 * fault outcome) or from the fixture's own counters, never from the profile's intent.
 */
import type { Page } from "playwright";
import type { BrowserProfile, FixtureDeclaration, ObservedError } from "@sentra/contracts";
import { BrowserPool } from "../../../../apps/runner/src/browser/pool";
import { freezeProfile, getBuiltInProfile } from "../../../../apps/runner/src/browser/profiles";
import { SessionManager } from "../../../../apps/runner/src/browser/session-manager";
import type { ExecutionSession } from "../../../../apps/runner/src/browser/execution-session";
import {
  assertSubjectStable,
  browserChildren,
  digestOfTree,
  fixtureCounters,
  hostSnapshot,
  nowIso,
  round,
  sleep,
  startFixture,
  SUBJECT_PATHS,
  summarize,
  writeJson,
} from "./lib";
import type { FixtureInstance } from "./lib";

const FIXTURE_DECLARATION: FixtureDeclaration = {
  declared: true,
  fixtureId: "sentra-verification-app",
  instanceOwnership: "run-owned-disposable",
  stateSeed: "local-operations",
  allowedMutations: [
    { method: "POST", relativePath: "/api/orders" },
    { method: "POST", relativePath: "/api/giftcards/redeem" },
  ],
};

const NO_FIXTURE: FixtureDeclaration = { declared: false };

interface Check {
  name: string;
  pass: boolean;
  observed: string;
  expected: string;
}

interface ScreenReadback {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  maxTouchPoints: number;
  pointerCoarse: boolean;
  pointerFine: boolean;
}

function customProfile({ baseId, overrides }: { baseId: string; overrides: Partial<Omit<BrowserProfile, "resolvedHash">> }): BrowserProfile {
  const base = getBuiltInProfile(baseId);
  if (base === undefined) {
    throw new Error(`missing built-in profile ${baseId}`);
  }
  const { resolvedHash: _unused, ...definition } = base;
  return freezeProfile({ ...definition, ...overrides });
}

async function readScreen(page: Page): Promise<ScreenReadback> {
  return page.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    maxTouchPoints: navigator.maxTouchPoints,
    pointerCoarse: window.matchMedia("(pointer: coarse)").matches,
    pointerFine: window.matchMedia("(pointer: fine)").matches,
  }));
}

async function pingMs(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const started = performance.now();
    await fetch(`/api/ping?cache=${Math.random()}`, { cache: "no-store" });
    return performance.now() - started;
  });
}

async function payloadMs({ page, path }: { page: Page; path: string }): Promise<{ ms: number; bytes: number }> {
  return page.evaluate(async (target) => {
    const started = performance.now();
    const response = await fetch(target, { cache: "no-store" });
    const bytes = (await response.arrayBuffer()).byteLength;
    return { ms: performance.now() - started, bytes };
  }, path);
}

async function placeOrder(page: Page): Promise<{ text: string; state: "placed" | "failed" | "other" }> {
  await page.click("[data-testid=catalog-load]");
  await page.waitForFunction(() => document.querySelector("#catalog-status")?.textContent === "loaded 3");
  await page.click("[data-testid=add-widget]");
  await page.click("#order-place");
  await page.waitForFunction(() => {
    const text = document.querySelector("#order-status")?.textContent ?? "";
    return /^placed ORD-/.test(text) || /^error \d{3}$/.test(text) || text === "timeout" || text === "offline";
  });
  const text = (await page.locator("#order-status").textContent()) ?? "";
  const state = /^placed ORD-/.test(text) ? "placed" : /^error \d{3}$|^timeout$|^offline$/.test(text) ? "failed" : "other";
  return { text, state };
}

/** Fixed JS loop for the CPU-throttle leak check (no timers, so the measurement is CPU-bound). */
async function cpuLoopMs(page: Page): Promise<number> {
  return page.evaluate(() => {
    const started = performance.now();
    let total = 0;
    for (let index = 0; index < 4_000_000; index += 1) {
      total += (index * 31) % 7;
    }
    return performance.now() - started + total * 0;
  });
}

interface SessionResult {
  role: string;
  profileId: string;
  sessionId: string;
  engineBrowsersStartedAfterOpen: number;
  screen: ScreenReadback;
  pingMs: number | null;
  payload: { ms: number; bytes: number } | null;
  order: { text: string; state: "placed" | "failed" | "other" } | null;
  cpuLoopMs: number | null;
  faultStatus: Array<{ ruleId: string; armed: boolean; occurrencesSeen: number; fired: boolean }>;
  conditionEvents: Array<{ condition: string; firedAt: string | null; cleanup: string }>;
  fixtureCounters: { ordersCreated: number; apiRequests: number } | null;
  errors: ObservedError[];
}

async function main(): Promise<void> {
  const digests: Record<string, string> = {};
  for (const path of SUBJECT_PATHS) {
    digests[path] = digestOfTree({ paths: [path] });
  }
  const hostAtStart = await hostSnapshot();
  const fixtures: FixtureInstance[] = [];
  const results: SessionResult[] = [];
  const checks: Check[] = [];
  const reps = 3;

  const normal = getBuiltInProfile("desktop-baseline");
  const mobile = getBuiltInProfile("mobile-layout");
  const slow = getBuiltInProfile("slow-connection");
  const builtInServiceFailure = getBuiltInProfile("service-failure");
  if (normal === undefined || mobile === undefined || slow === undefined || builtInServiceFailure === undefined) {
    throw new Error("built-in profiles changed");
  }
  const matchingFault = customProfile({
    baseId: "service-failure",
    overrides: {
      id: "custom-orders-post-503",
      apiRules: [
        {
          id: "orders-post-503",
          match: { method: "POST", relativePath: "/api/orders", occurrence: 1 },
          trigger: { kind: "after-step", stepIndex: 0 },
          fixtureOnly: true,
          fault: { kind: "http-error", status: 503, body: null },
        },
      ],
    },
  });
  const throttledCpu = customProfile({ baseId: "desktop-baseline", overrides: { id: "custom-cpu-4x", cpuSlowdownRate: 4 } });

  for (let rep = 1; rep <= reps; rep += 1) {
    const pool = new BrowserPool();
    // Six concurrent matrix sessions plus the restoration session opened while `normal` is still live.
    pool.setSlotLimit(7);
    const sessions = new SessionManager(pool);
    const repChecks: Check[] = [];
    let engineBrowsers = 0;
    try {
      const fixtureNormal = await startFixture({ seed: `iso-normal-${rep}` });
      const fixtureMobile = await startFixture({ seed: `iso-mobile-${rep}` });
      const fixtureSlow = await startFixture({ seed: `iso-slow-${rep}` });
      const fixtureFault = await startFixture({ seed: `iso-fault-${rep}` });
      const fixtureUnmatched = await startFixture({ seed: `iso-unmatched-${rep}` });
      fixtures.push(fixtureNormal, fixtureMobile, fixtureSlow, fixtureFault, fixtureUnmatched);

      const open = async ({ role, profile, baseUrl, fixture }: { role: string; profile: BrowserProfile; baseUrl: string; fixture: FixtureDeclaration }): Promise<ExecutionSession> =>
        sessions.open({
          runId: null,
          attemptId: `iso-${rep}-${role}`,
          executionKey: null,
          targetInstance: "dev",
          baseUrl,
          profile,
          fixture,
        });

      const [sessionNormal, sessionMobile, sessionSlow, sessionFault, sessionUnmatched, sessionCpu] = await Promise.all([
        // The sibling places an order, so it declares the same disposable fixture but carries no fault rule.
        open({ role: "normal", profile: normal, baseUrl: fixtureNormal.baseUrl, fixture: FIXTURE_DECLARATION }),
        open({ role: "mobile", profile: mobile, baseUrl: fixtureMobile.baseUrl, fixture: NO_FIXTURE }),
        open({ role: "slow", profile: slow, baseUrl: fixtureSlow.baseUrl, fixture: NO_FIXTURE }),
        open({ role: "fault", profile: matchingFault, baseUrl: fixtureFault.baseUrl, fixture: FIXTURE_DECLARATION }),
        open({ role: "unmatched", profile: builtInServiceFailure, baseUrl: fixtureUnmatched.baseUrl, fixture: FIXTURE_DECLARATION }),
        open({ role: "cpu", profile: throttledCpu, baseUrl: fixtureNormal.baseUrl, fixture: NO_FIXTURE }),
      ]);
      engineBrowsers = pool.stats().engineBrowsersStarted;

      // Conditions are applied at open; navigation happens after them, as in a real execution.
      await Promise.all([
        sessionNormal.page.goto(new URL("flow-a", fixtureNormal.baseUrl).href, { waitUntil: "load" }),
        sessionMobile.page.goto(new URL("flow-a", fixtureMobile.baseUrl).href, { waitUntil: "load" }),
        sessionSlow.page.goto(new URL("flow-a", fixtureSlow.baseUrl).href, { waitUntil: "load" }),
        sessionFault.page.goto(new URL("flow-a", fixtureFault.baseUrl).href, { waitUntil: "load" }),
        sessionUnmatched.page.goto(new URL("flow-a", fixtureUnmatched.baseUrl).href, { waitUntil: "load" }),
        sessionCpu.page.goto(new URL("flow-a", fixtureNormal.baseUrl).href, { waitUntil: "load" }),
      ]);

      // Every context shares the one engine and has its own page.
      repChecks.push({
        name: "one browser process for six contexts",
        pass: engineBrowsers === 1 && pool.stats().peakContexts === 6 && pool.stats().peakPages >= 6,
        observed: `engines=${engineBrowsers} peakContexts=${pool.stats().peakContexts} peakPages=${pool.stats().peakPages}`,
        expected: "engines=1, 6 contexts, 6 pages",
      });

      // Arm the after-step rules the way the step executor does, otherwise "never fired" would be trivial.
      sessionFault.stepCompleted(0);
      sessionUnmatched.stepCompleted(0);

      const screens = {
        normal: await readScreen(sessionNormal.page),
        mobile: await readScreen(sessionMobile.page),
        slow: await readScreen(sessionSlow.page),
        fault: await readScreen(sessionFault.page),
      };

      repChecks.push({
        name: "desktop contexts read back 1440x900 @1x, no touch",
        pass:
          screens.normal.innerWidth === 1440 &&
          screens.normal.innerHeight === 900 &&
          screens.normal.devicePixelRatio === 1 &&
          screens.normal.maxTouchPoints === 0,
        observed: JSON.stringify(screens.normal),
        expected: "1440x900 @1 pointer:fine maxTouchPoints 0",
      });
      repChecks.push({
        name: "mobile context reads back 390x844 @2x, coarse pointer, touch",
        pass:
          screens.mobile.innerWidth === 390 &&
          screens.mobile.innerHeight === 844 &&
          screens.mobile.devicePixelRatio === 2 &&
          screens.mobile.maxTouchPoints > 0 &&
          screens.mobile.pointerCoarse,
        observed: JSON.stringify(screens.mobile),
        expected: "390x844 @2 pointer:coarse maxTouchPoints > 0",
      });
      repChecks.push({
        name: "screen settings do not leak between contexts",
        pass:
          screens.slow.innerWidth === screens.normal.innerWidth &&
          screens.fault.innerWidth === screens.normal.innerWidth &&
          screens.normal.devicePixelRatio !== screens.mobile.devicePixelRatio,
        observed: JSON.stringify(screens),
        expected: "slow/fault at desktop size, mobile distinct",
      });

      // Latency: shaped context versus its siblings, measured inside each page.
      const pings = {
        normal: await pingMs(sessionNormal.page),
        slow: await pingMs(sessionSlow.page),
        fault: await pingMs(sessionFault.page),
      };
      const payloads = {
        normal: await payloadMs({ page: sessionNormal.page, path: "/payload/200000" }),
        slow: await payloadMs({ page: sessionSlow.page, path: "/payload/200000" }),
      };
      repChecks.push({
        name: "transport shaping stays inside its own context",
        pass: pings.slow >= 120 && pings.normal <= 50 && pings.fault <= 50 && payloads.slow.ms > payloads.normal.ms * 2,
        observed: `ping normal=${round(pings.normal)}ms slow=${round(pings.slow)}ms fault=${round(pings.fault)}ms; payload normal=${round(payloads.normal.ms)}ms (${payloads.normal.bytes}B) slow=${round(payloads.slow.ms)}ms (${payloads.slow.bytes}B)`,
        expected: "slow ping >= 120 ms and payload > 2x normal; siblings <= 50 ms",
      });

      // API fault: matching rule fires only in its own context.
      const faultOrder = await placeOrder(sessionFault.page);
      const normalOrder = await placeOrder(sessionNormal.page);
      const unmatchedOrder = await placeOrder(sessionUnmatched.page);
      repChecks.push({
        name: "declared POST /api/orders fault fires only in its own context",
        pass: faultOrder.state === "failed" && normalOrder.state === "placed",
        observed: `fault=${faultOrder.text} normal=${normalOrder.text}`,
        expected: "fault context fails, sibling places the order",
      });
      const faultCounters = await fixtureCounters({ baseUrl: fixtureFault.baseUrl });
      const normalCounters = await fixtureCounters({ baseUrl: fixtureNormal.baseUrl });
      repChecks.push({
        name: "fulfilled error is not forwarded to the fixture",
        pass: faultCounters.ordersCreated === 0 && normalCounters.ordersCreated >= 1,
        observed: `fault fixture ordersCreated=${faultCounters.ordersCreated}; normal fixture ordersCreated=${normalCounters.ordersCreated}`,
        expected: "fault fixture 0, normal fixture >= 1",
      });

      // Built-in service-failure declares GET /api/orders, which this fixture does not serve: it must
      // stay unmatched and must not be mistaken for an app failure.
      const unmatchedStatus = sessionUnmatched.faultStatus();
      repChecks.push({
        name: "unmatched declared rule is reported, not invented",
        pass:
          unmatchedOrder.state === "placed" &&
          unmatchedStatus.length === 1 &&
          unmatchedStatus[0]?.armed === true &&
          unmatchedStatus[0]?.fired === false &&
          unmatchedStatus[0]?.occurrencesSeen === 0,
        observed: `order=${unmatchedOrder.text} rules=${JSON.stringify(unmatchedStatus)}`,
        expected: "order placed, rule armed but never matched (0 occurrences, not fired)",
      });

      // CPU throttle: page-scoped, not context-scoped.
      const [cpuLoopThrottled, cpuLoopNormal] = await Promise.all([cpuLoopMs(sessionCpu.page), cpuLoopMs(sessionNormal.page)]);
      repChecks.push({
        name: "4x CPU slowdown applies to its page only",
        pass: cpuLoopThrottled > cpuLoopNormal * 2,
        observed: `throttled=${round(cpuLoopThrottled)}ms normal=${round(cpuLoopNormal)}ms`,
        expected: "throttled > 2x normal while both run concurrently",
      });

      // Collect per-session evidence before closing.
      const capture = async ({
        role,
        session,
        fixture,
        screen,
      }: {
        role: string;
        session: ExecutionSession;
        fixture: FixtureInstance | null;
        screen: ScreenReadback;
      }): Promise<void> => {
        const summary = await session.close();
        results.push({
          role,
          profileId: session.profile.id,
          sessionId: session.sessionId,
          engineBrowsersStartedAfterOpen: engineBrowsers,
          screen,
          pingMs: role === "slow" ? pings.slow : role === "normal" ? pings.normal : role === "fault" ? pings.fault : null,
          payload: role === "slow" ? payloads.slow : role === "normal" ? payloads.normal : null,
          order: role === "fault" ? faultOrder : role === "normal" ? normalOrder : role === "unmatched" ? unmatchedOrder : null,
          cpuLoopMs: role === "cpu" ? cpuLoopThrottled : role === "normal" ? cpuLoopNormal : null,
          faultStatus: summary.faultStatus,
          conditionEvents: summary.conditionEvents.map((event) => ({ condition: event.condition, firedAt: event.firedAt, cleanup: event.cleanup })),
          fixtureCounters: fixture === null ? null : await fixtureCounters({ baseUrl: fixture.baseUrl }),
          errors: summary.errors,
        });
      };

      // Close adverse sessions first, then prove a fresh context on the same browser is unaffected.
      await capture({ role: "fault", session: sessionFault, fixture: fixtureFault, screen: screens.fault });
      await capture({ role: "slow", session: sessionSlow, fixture: fixtureSlow, screen: screens.slow });
      await capture({ role: "unmatched", session: sessionUnmatched, fixture: fixtureUnmatched, screen: screens.fault });
      await capture({ role: "cpu", session: sessionCpu, fixture: null, screen: screens.normal });
      await capture({ role: "mobile", session: sessionMobile, fixture: fixtureMobile, screen: screens.mobile });

      const freshAfter = await sessions.open({
        runId: null,
        attemptId: `iso-${rep}-fresh`,
        executionKey: null,
        targetInstance: "dev",
        baseUrl: fixtureNormal.baseUrl,
        profile: normal,
        fixture: FIXTURE_DECLARATION,
      });
      await freshAfter.page.goto(new URL("flow-a", fixtureNormal.baseUrl).href, { waitUntil: "load" });
      const freshPing = await pingMs(freshAfter.page);
      const freshOrder = await placeOrder(freshAfter.page);
      repChecks.push({
        name: "closing an adverse session restores the shared pool",
        pass: freshPing <= 50 && freshOrder.state === "placed",
        observed: `fresh ping=${round(freshPing)}ms order=${freshOrder.text}`,
        expected: "ping <= 50 ms and order placed",
      });
      const freshSummary = await freshAfter.close();
      results.push({
        role: "fresh-after-adverse",
        profileId: normal.id,
        sessionId: freshAfter.sessionId,
        engineBrowsersStartedAfterOpen: pool.stats().engineBrowsersStarted,
        screen: screens.normal,
        pingMs: freshPing,
        payload: null,
        order: freshOrder,
        cpuLoopMs: null,
        faultStatus: freshSummary.faultStatus,
        conditionEvents: freshSummary.conditionEvents.map((event) => ({ condition: event.condition, firedAt: event.firedAt, cleanup: event.cleanup })),
        fixtureCounters: await fixtureCounters({ baseUrl: fixtureNormal.baseUrl }),
        errors: freshSummary.errors,
      });

      await capture({ role: "normal", session: sessionNormal, fixture: fixtureNormal, screen: screens.normal });
    } finally {
      await sessions.shutdown();
      for (const fixture of fixtures.splice(0)) {
        await fixture.stop();
      }
      await sleep({ ms: 200 });
      const leftover = await browserChildren();
      repChecks.push({
        name: "shutdown leaves no browser process or session behind",
        pass: leftover.length === 0 && pool.stats().openContexts === 0,
        observed: `browsers=${leftover.length} openContexts=${pool.stats().openContexts}`,
        expected: "0 / 0",
      });
    }
    checks.push(
      ...repChecks.map((check) => ({ ...check, name: `rep${rep}: ${check.name}` })),
    );
  }

  assertSubjectStable({ expected: digests });
  const failed = checks.filter((check) => !check.pass);
  const payload = {
    summary: {
      startedAt: nowIso(),
      endedAt: nowIso(),
      reps,
      hostAtStart,
      hostAtEnd: await hostSnapshot(),
      checks,
      failedCount: failed.length,
      conditionEventSummary: results.map((result) => ({
        role: result.role,
        profileId: result.profileId,
        conditions: result.conditionEvents,
        faultStatus: result.faultStatus,
        errors: result.errors.length,
      })),
    },
    results,
  };
  const path = writeJson({ name: `isolation-${new Date().toISOString().replaceAll(":", "-")}.json`, value: payload });
  console.log(JSON.stringify({ path, failed, checks: summarize(checks.map((check) => (check.pass ? 1 : 0))) }, null, 2));
}

process.on("unhandledRejection", (reason) => {
  console.error("unhandled rejection:", reason);
  process.exitCode = 1;
});

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
