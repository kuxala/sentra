#!/usr/bin/env node
// demo:verify. Two fix-mode runs against the demo app: the good patch and the regression patch.
// Deterministic triage (no model), hand-written repro, every other step is a plain runner command.
// Node built-ins only. Usage: node scripts/demo-verify.mjs [--app <url>] [--repo <path>] [--slots <n>] [--calibrate]
// --slots N asks run init for N browser slots; absent, the runner uses this machine's cached validated tier (else 1).
// --calibrate first measures the demo fixture at tiers 1, 2, 4, 6, 8 in a separate run, filling that cache.
// --replay runner|orchestrator (default runner): who replays the impacted keys during verify.
// --two-bugs: one run with both planted bugs (app started with --seed two-bugs); both verifies run concurrently
// unless --serial. Expects Verified for both good patches.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TESTS_DIR = join(ROOT, "demo", "tests");
const ASSETS_DIR = join(ROOT, "scripts", "demo-verify");
/** The planted bugs. The cable tray bug exists only when the app runs with `--seed two-bugs`. */
const COUPON_BUG = {
  executionKey: "FN-CPN-DB",
  reproFile: "SN-1.mjs",
  goodDiff: "good.diff",
  defectSignature: "SAVE10 coupon takes off 10 cents flat instead of 10 percent of the subtotal",
  note: {
    title: "Cart total after SAVE10 is 10 cents off instead of 10 percent off",
    location: "/cart",
    expected: "Apply SAVE10 on a $82.50 subtotal shows a total of $74.25",
    actual: "The total shows $82.40: only 10 cents are taken off",
    reproSteps: ["Add Oak Monitor Riser and Ceramic Pen Cup to the cart (subtotal $82.50)", "Open /cart", "Enter SAVE10 and click Apply"],
    severity: "high",
    area: "cart",
  },
};
const CABLE_TRAY_BUG = {
  executionKey: "FN-CTR-DB",
  reproFile: "SN-2.mjs",
  goodDiff: "good-sn2.diff",
  defectSignature: "Cable Tray product page shows $25.40 instead of the $24.50 catalog price",
  note: {
    title: "Cable Tray detail price has two digits swapped",
    location: "/product/cable-tray",
    expected: "The Cable Tray product page shows $24.50",
    actual: "The product page shows $25.40",
    reproSteps: ["Open /product/cable-tray"],
    severity: "medium",
    area: "product",
  },
};
const TWO_BUGS_SEED = "two-bugs";
const BASELINE_PROFILE_ID = "desktop-baseline";
const MAX_DEFERRED_ROUNDS = 5;
const CALIBRATION_CEILING = 8;
/** Same P0 budgets as `sentra-runner test` (apps/runner/src/composite/test-command.ts). */
const CALIBRATION_BUDGETS = {
  maxPeakRssSumMiB: 6144,
  maxMeanCpuPercent: 600,
  stageDeadlineMs: 120_000,
  actionTimeoutMs: 10_000,
  maxSwapGrowthMiB: 256,
  admissionRssHeadroom: 0.9,
};

function readFlag(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const base = process.env.INIT_CWD ?? process.cwd();
const APP_URL = readFlag("app") ?? `http://127.0.0.1:${process.env.DEMO_APP_PORT ?? 5190}`;
const REPO_PATH = resolve(readFlag("repo") ? resolve(base, readFlag("repo")) : join(ROOT, ".demo", "app"));
const DAEMON_PORT = Number(process.env.SENTRA_RUNNER_PORT ?? process.env.RUNNER_PORT ?? process.env.PORT ?? 5182);
const SLOTS = readFlag("slots") === undefined ? undefined : Number(readFlag("slots"));
const CALIBRATE = process.argv.includes("--calibrate");
const TWO_BUGS = process.argv.includes("--two-bugs");
const SERIAL = process.argv.includes("--serial");
const REPLAY_MODE = readFlag("replay") ?? "runner";
if (REPLAY_MODE !== "runner" && REPLAY_MODE !== "orchestrator") {
  console.error(`demo:verify: --replay must be runner or orchestrator, got ${REPLAY_MODE}`);
  process.exit(1);
}
const START_COMMAND = TWO_BUGS ? `node server.mjs --port {port} --seed ${TWO_BUGS_SEED}` : "node server.mjs --port {port}";
if (SLOTS !== undefined && !(Number.isInteger(SLOTS) && SLOTS >= 1 && SLOTS <= 50)) {
  console.error(`demo:verify: --slots must be an integer 1-50, got ${readFlag("slots")}`);
  process.exit(1);
}

class StepError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function log(text) {
  console.log(`  ${text}`);
}

async function health() {
  try {
    const response = await fetch(`http://127.0.0.1:${DAEMON_PORT}/health`, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

async function ensureDaemon() {
  if (await health()) return;
  const started = spawnSync(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), join(ROOT, "apps", "runner", "src", "cli.ts"), "daemon", "start"],
    { cwd: ROOT, env: { ...process.env, SENTRA_RUNNER_PORT: String(DAEMON_PORT), PORT: String(DAEMON_PORT) }, encoding: "utf8" },
  );
  if (started.status !== 0 || !(await health())) {
    throw new StepError("daemon-start-failed", `runner did not start on ${DAEMON_PORT}: ${started.stdout}${started.stderr}`);
  }
}

/** Commands slow enough to be worth a wall-time line of their own. */
const TIMED_COMMANDS = new Set(["map", "scenario run", "visual check", "repro check", "baseline check", "worktree create", "verify", "verify record-scenarios"]);

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** One daemon request; throws StepError on ok:false. Prints a wall-time line for the slow commands. */
async function call(command, fields = {}) {
  const startedAt = Date.now();
  try {
    return await send(command, fields);
  } finally {
    if (TIMED_COMMANDS.has(command)) log(`[${seconds(Date.now() - startedAt)}] ${command}`);
  }
}

async function send(command, fields) {
  const response = await fetch(`http://127.0.0.1:${DAEMON_PORT}/command`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...fields, command }),
  });
  const body = await response.json();
  if (body.ok !== true) {
    throw new StepError(body.error?.code ?? "transport", `${command}: ${body.error?.message ?? JSON.stringify(body)}`);
  }
  return body.result;
}

function loadHandTests() {
  return readdirSync(TESTS_DIR)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => JSON.parse(readFileSync(join(TESTS_DIR, file), "utf8")));
}

function stamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/** Submit keys, resubmitting the ones the runner deferred behind the baseline barrier. Returns every outcome seen last per key. */
async function scenarioRunSettled({ runId, executionKeys }) {
  const outcomes = new Map();
  let remaining = executionKeys;
  for (let round = 1; remaining.length > 0; round += 1) {
    const result = await call("scenario run", { runId, executionKeys: remaining });
    for (const outcome of result.outcomes) outcomes.set(outcome.executionKey, outcome);
    remaining = result.deferred.map((entry) => entry.executionKey);
    if (remaining.length === 0) break;
    if (round >= MAX_DEFERRED_ROUNDS) {
      throw new StepError("deferred-stuck", `still deferred after ${MAX_DEFERRED_ROUNDS} submissions: ${remaining.join(", ")}`);
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  return outcomes;
}

/** Deterministic triage: one fresh retry `<key>-t1` through the runner, same profile and steps, then `triage record`. */
async function triageConfirm({ runId, execution, initialOutcome, bug }) {
  const key = execution.executionKey;
  const attemptId = `${key}-t1`;
  const session = await call("session open", { runId, attemptId, executionKey: key, targetInstance: "dev", profile: execution.profile });
  const steps = [
    ...execution.setup.map((action) => ({ phase: "setup", action })),
    ...execution.actions.map((action) => ({ phase: "action", action })),
    ...execution.checks.map((check) => ({ phase: "check", action: { kind: "check", instruction: check.description, expectation: check.expectation } })),
  ];
  const failures = [];
  let screenshotPath = null;
  try {
    for (const step of steps) {
      const result = await call("step", {
        runId,
        sessionId: session.sessionId,
        attemptId,
        purpose: "triage",
        scenarioKey: key,
        targetInstance: "dev",
        action: step.action,
        modelLabel: null,
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
      });
      const { entry } = result;
      if (entry.screenshot?.status === "captured") screenshotPath = entry.screenshot.path;
      const label = `step ${entry.stepIndex} (${entry.actionKind}: ${entry.instruction})`;
      if (entry.errorText !== null) {
        failures.push(`${label}: ${entry.errorText}`);
        if (step.phase !== "check") break;
      } else if (entry.expectationMet === false) {
        failures.push(`${label}: expectation not met`);
        if (step.phase !== "check") break;
      }
    }
  } finally {
    await call("session close", { runId, sessionId: session.sessionId }).catch(() => undefined);
  }
  if (failures.length === 0) {
    throw new StepError("triage-not-confirmed", `${key} passed on retry; the demo defect should fail every time`);
  }
  const profile = { id: execution.profile.id, revision: execution.profile.revision, resolvedHash: execution.profile.resolvedHash };
  const recorded = await call("triage record", {
    runId,
    result: {
      outcome: "confirmed",
      runId,
      executionKey: key,
      scenarioId: execution.scenarioId,
      engine: execution.engine,
      profile,
      conditionEvidence: [],
      initialObservation: { observed: initialOutcome.observed, screenshotPath: null },
      reason: "Fresh retry failed on the same expectation as the first run.",
      retry: { status: "fail", attemptId, evidence: failures.join("; "), screenshotPath },
      defectSignature: bug.defectSignature,
    },
    bugNote: {
      title: bug.note.title,
      agent: execution.agent,
      location: bug.note.location,
      defectSignature: bug.defectSignature,
      expected: bug.note.expected,
      actual: bug.note.actual,
      setupSteps: [],
      reproSteps: bug.note.reproSteps,
      profiles: [profile],
      faultEvidence: [],
      fixture: null,
      screenshotPaths: screenshotPath === null ? [] : [screenshotPath],
      severity: bug.note.severity,
      area: bug.note.area,
    },
  });
  if (recorded.result.bugId === undefined) {
    throw new StepError("triage-no-bug-id", "triage record answered without a bug id");
  }
  return recorded.result.bugId;
}

/** Replays every impacted key on both targets and records them. Returns the keys that never started. */
async function replayImpacted({ runId, bugId, state, impactedKeys, signatureByKey }) {
  const targets = {
    baseline: { targetInstance: "worktree-before", baseUrl: `http://127.0.0.1:${state.baselinePort}/`, instanceId: `before-${bugId}` },
    patched: { targetInstance: "worktree-after", baseUrl: `http://127.0.0.1:${state.patchedPort}/`, instanceId: `after-${bugId}` },
  };
  const replays = [];
  const unstarted = [];
  for (const side of ["baseline", "patched"]) {
    const target = targets[side];
    const visualKeys = impactedKeys.filter((key) => key.startsWith("VS-"));
    const typedKeys = impactedKeys.filter((key) => !key.startsWith("VS-"));
    const results = [];
    if (typedKeys.length > 0) {
      const reply = await call("scenario run", { runId, executionKeys: typedKeys, target });
      results.push(...reply.outcomes.map((outcome) => ({ executionKey: outcome.executionKey, status: outcome.status, attemptId: outcome.attemptId })));
    }
    if (visualKeys.length > 0) {
      const reply = await call("visual check", { runId, executionKeys: visualKeys, target });
      results.push(...reply.executions.map((execution) => ({ executionKey: execution.executionKey, status: execution.status, attemptId: execution.attemptId })));
    }
    for (const key of impactedKeys) {
      const result = results.find((candidate) => candidate.executionKey === key);
      if (result === undefined || result.attemptId === null) {
        unstarted.push(`${key} (${side})`);
        continue;
      }
      replays.push({
        executionKey: key,
        side,
        status: result.status,
        defectSignature: result.status === "FAIL" ? (signatureByKey.get(key) ?? null) : null,
        attemptId: result.attemptId,
      });
    }
  }
  const recorded = await call("verify record-scenarios", { runId, bugId, replays });
  return { verify: recorded.verify, unstarted };
}

/** Prints the `timings` section of metrics.json: phases, gates, slot wait, agents and replays. */
function printTimings({ timings }) {
  if (timings === undefined) {
    log("timings: none recorded");
    return;
  }
  log(`phases: ${timings.phases.map((p) => `${p.phase} ${p.durationMs === null ? "open" : seconds(p.durationMs)}`).join(", ")}`);
  for (const gate of timings.gates) {
    log(`gate ${gate.gate}: ${gate.count}x total ${seconds(gate.totalMs)}, p50/bug ${gate.p50PerBugMs === null ? "n/a" : seconds(gate.p50PerBugMs)}, ${gate.browserExecutions} browser executions`);
  }
  log(`slot wait: ${timings.slotWait.count} admissions, total ${seconds(timings.slotWait.totalMs)}, max ${seconds(timings.slotWait.maxMs)}`);
  log(`replays: ${timings.replays.total} attempts (${timings.replays.perBug.map((entry) => `${entry.bugId}=${entry.attempts}`).join(", ") || "none"})`);
}

function describeCapacity(capacity) {
  const validated = capacity.tiers.filter((tier) => tier.status === "validated").map((tier) => tier.slots);
  const others = capacity.tiers.filter((tier) => tier.status !== "validated").map((tier) => `${tier.slots} ${tier.status}`);
  const source = capacity.reusedFrom === undefined ? "measured now" : `cached from ${capacity.reusedFrom.measuredAt}`;
  return `validated tiers ${validated.length > 0 ? validated.join(", ") : "none"}${others.length > 0 ? ` (${others.join(", ")})` : ""}, effective ${capacity.effectiveSlots} slot(s), ${source}`;
}

/** The disposable fixture declaration the demo shop announces on /__identity (same rule as `sentra-runner test`). */
async function demoFixture() {
  const response = await fetch(new URL("/__identity", APP_URL), { signal: AbortSignal.timeout(3000) });
  const body = await response.json();
  if (!response.ok || typeof body.fixture !== "string" || body.fixture === "") throw new StepError("fixture-unknown", `${APP_URL}/__identity names no fixture`);
  return { declared: true, fixtureId: body.fixture, instanceOwnership: "run-owned-disposable", stateSeed: typeof body.seed === "string" && body.seed !== "" ? body.seed : "default", allowedMutations: [] };
}

/** Separate run on the controlled demo fixture: tiers up to 8, stored in the per-machine capacity cache. */
async function calibrate() {
  console.log("\n== calibrate ==");
  const fixture = await demoFixture();
  const init = await call("run init", {
    name: `demo-verify-calibrate-${stamp()}`,
    appUrl: APP_URL,
    repoPath: REPO_PATH,
    startCommand: START_COMMAND,
    scope: { kind: "all" },
    mode: "report-only",
    agents: ["functional"],
    engines: ["chromium"],
    requestedBrowserSlots: CALIBRATION_CEILING,
    fixture,
  });
  const runId = init.record.config.runId;
  try {
    const { capacity } = await call("capacity calibrate", { runId, fixtureId: fixture.fixtureId, requestedCeiling: CALIBRATION_CEILING, budgets: CALIBRATION_BUDGETS, recalibrate: true });
    log(`fixture ${fixture.fixtureId}: ${describeCapacity(capacity)}`);
    // A calibration-only run records no phases, so it cannot "finish"; the cache entry is already written.
    await call("run end", { runId, state: "cancelled", reason: "demo:verify calibration only" });
  } catch (error) {
    await call("run end", { runId, state: "failed", reason: `demo:verify calibrate: ${error.message}`.slice(0, 500) }).catch(() => undefined);
    throw error;
  }
}

/** Effective slots of the run as the runner set them at init (capacity.json). */
function logCapacity(runFolder) {
  try {
    log(`capacity: ${describeCapacity(JSON.parse(readFileSync(join(runFolder, "capacity.json"), "utf8")))}`);
  } catch (error) {
    log(`capacity: unreadable (${error.message})`);
  }
}

/** Verdict text for one verify result. */
function verdictOf(verify) {
  return verify.state.status === "verified" ? "verified" : verify.state.status === "unverified" ? `unverified: ${verify.state.reason}` : "unverified: replays incomplete";
}

/** One verify. `runner` mode: the runner replays the impacted keys itself inside the call. Returns verdict and wall span. */
async function verifyOne({ runId, bugId, signatureByKey }) {
  const startedAt = new Date();
  let unstarted = [];
  let verify;
  if (REPLAY_MODE === "runner") {
    ({ verify } = await call("verify", { runId, bugId, replayMode: "runner" }));
  } else {
    ({ verify } = await call("verify", { runId, bugId }));
    if (verify.state.status === "awaiting-scenarios") {
      const replayed = await replayImpacted({
        runId,
        bugId,
        state: verify.state,
        impactedKeys: verify.impactedScenarios.map((scenario) => scenario.executionKey),
        signatureByKey,
      });
      verify = replayed.verify;
      unstarted = replayed.unstarted;
    }
  }
  const endedAt = new Date();
  const note = unstarted.length > 0 && verify.state.status !== "verified" ? ` (replay did not start: ${unstarted.join(", ")})` : "";
  return { bugId, verdict: `${verdictOf(verify)}${note}`, startedAt, endedAt };
}

/** One fix-mode run. `fixes` pairs each planted bug with the patch applied for it; every bug is triaged, reproduced and verified. */
async function runPipeline({ label, fixes }) {
  console.log(`\n== ${label} ==`);
  const pipelineStartedAt = Date.now();
  const name = `demo-verify-${label}-${stamp()}`;
  const init = await call("run init", {
    name,
    appUrl: APP_URL,
    repoPath: REPO_PATH,
    startCommand: START_COMMAND,
    scope: { kind: "all" },
    mode: "fix",
    agents: ["functional", "chaos"],
    engines: ["chromium"],
    ...(SLOTS === undefined ? {} : { requestedBrowserSlots: SLOTS }),
  });
  const runId = init.record.config.runId;
  const runFolder = init.runFolder;
  log(`run ${runId}  requested slots ${init.record.config.requestedBrowserSlots}  replay ${REPLAY_MODE}${fixes.length > 1 ? `  verify ${SERIAL || REPLAY_MODE !== "runner" ? "serial" : "concurrent"}` : ""}`);
  logCapacity(runFolder);
  try {
    await call("run phase", { runId, phase: "mapping" });
    await call("map", { runId });
    const compiled = await call("plan compile", { runId, tests: loadHandTests() });
    const validation = await call("plan validate", { runId });
    if (!validation.valid) throw new StepError("plan-invalid", validation.issues.join("; "));
    await call("plan render", { runId });
    log(`${compiled.executionKeys.length} executions compiled`);

    await call("run phase", { runId, phase: "testing" });
    const plan = JSON.parse(readFileSync(isAbsolute(compiled.planPath) ? compiled.planPath : resolve(REPO_PATH, compiled.planPath), "utf8"));
    const baselineKeys = plan.executions.filter((e) => e.profile.id === BASELINE_PROFILE_ID).map((e) => e.executionKey);
    const otherKeys = plan.executions.filter((e) => e.profile.id !== BASELINE_PROFILE_ID).map((e) => e.executionKey);
    const outcomes = await scenarioRunSettled({ runId, executionKeys: baselineKeys });
    for (const [key, outcome] of await scenarioRunSettled({ runId, executionKeys: otherKeys })) outcomes.set(key, outcome);
    await call("scenario visited", { runId });
    log("scenarios run");

    for (const { bug } of fixes) {
      const initial = outcomes.get(bug.executionKey);
      if (initial === undefined || initial.status !== "FAIL") {
        throw new StepError("planted-bug-missing", `${bug.executionKey} should FAIL at baseline, got ${initial?.status ?? "no outcome"}`);
      }
    }
    await call("run phase", { runId, phase: "triage" });
    const bugs = [];
    for (const fix of fixes) {
      const execution = plan.executions.find((e) => e.executionKey === fix.bug.executionKey);
      const bugId = await triageConfirm({ runId, execution, initialOutcome: outcomes.get(fix.bug.executionKey), bug: fix.bug });
      log(`triage confirmed ${bugId} (${fix.bug.executionKey})`);
      bugs.push({ ...fix, bugId });
    }

    await call("run phase", { runId, phase: "reproducing" });
    mkdirSync(join(runFolder, "repro"), { recursive: true });
    for (const { bug, bugId } of bugs) {
      copyFileSync(join(ASSETS_DIR, bug.reproFile), join(runFolder, "repro", `${bugId}.mjs`));
      const repro = await call("repro check", { runId, bugId });
      if (repro.verdict !== "reproduced") throw new StepError("repro-not-reproduced", `repro check ${bugId} verdict: ${repro.verdict}`);
      log(`repro ${bugId} reproduced`);
    }

    await call("run phase", { runId, phase: "fixing" });
    const baseline = await call("baseline check", { runId, bugIds: bugs.map((entry) => entry.bugId) });
    for (const { bugId } of bugs) {
      const eligibility = baseline.results.find((result) => result.bugId === bugId)?.eligibility;
      if (eligibility?.eligible !== true) throw new StepError("bug-ineligible", `baseline check ${bugId}: ${eligibility?.reason ?? "no result"}`);
    }
    for (const reuse of baseline.reused ?? []) log(`baseline ${reuse.bugId} reused dev attempts ${reuse.reusedAttemptIds.join(", ")}`);
    for (const { bugId, diffFile } of bugs) {
      const worktree = await call("worktree create", { runId, bugId });
      // Windows checkouts may be CRLF (core.autocrlf) in the patch and in the worktree: feed the patch as LF on stdin and ignore whitespace differences.
      const patch = readFileSync(join(ASSETS_DIR, diffFile), "utf8").replace(/\r\n/g, "\n");
      const applied = spawnSync("git", ["apply", "--ignore-whitespace", "-"], { cwd: worktree.worktreePath, input: patch, encoding: "utf8" });
      if (applied.status !== 0) throw new StepError("patch-apply-failed", `git apply ${diffFile}: ${applied.stderr}`);
      await call("fix record", { runId, bugId, outcome: "patch-ready", worktreePath: worktree.worktreePath });
      log(`patch ${diffFile} applied for ${bugId} in ${worktree.worktreePath}`);
    }

    await call("run phase", { runId, phase: "verifying" });
    const signatureByKey = new Map(bugs.map(({ bug }) => [bug.executionKey, bug.defectSignature]));
    const verified = [];
    if (SERIAL || REPLAY_MODE !== "runner") {
      for (const { bugId } of bugs) verified.push(await verifyOne({ runId, bugId, signatureByKey }));
    } else {
      verified.push(...await Promise.all(bugs.map(({ bugId }) => verifyOne({ runId, bugId, signatureByKey }))));
    }
    for (const entry of verified) log(`verdict ${entry.bugId} ${entry.verdict}  span ${entry.startedAt.toISOString()} -> ${entry.endedAt.toISOString()} (${((entry.endedAt - entry.startedAt) / 1000).toFixed(1)} s)`);
    if (verified.length > 1) {
      const overlapMs = Math.min(...verified.map((entry) => entry.endedAt.getTime())) - Math.max(...verified.map((entry) => entry.startedAt.getTime()));
      log(`verify spans overlap ${(Math.max(0, overlapMs) / 1000).toFixed(1)} s`);
    }

    await call("run phase", { runId, phase: "reporting" });
    const { metrics } = await call("metrics", { runId });
    printTimings({ timings: metrics.timings });
    const report = await call("report", { runId, open: false });
    await call("table", { runId, phase: "final" });
    await call("run end", { runId, state: "finished" });
    log(`total wall time ${seconds(Date.now() - pipelineStartedAt)}`);
    const reportPath = report.reportPath === null ? "(no report)" : resolve(report.reportPath);
    return bugs.map(({ bugId, diffFile }) => ({ patch: `${diffFile} (${bugId})`, verdict: verified.find((entry) => entry.bugId === bugId)?.verdict ?? "unverified: no verify", reportPath }));
  } catch (error) {
    await call("run end", { runId, state: "failed", reason: `demo:verify ${label}: ${error.message}`.slice(0, 500) }).catch(() => undefined);
    throw error;
  }
}

/** The dev app must run with the seed the mode expects, or the planted bug set differs. */
async function requireAppSeed(expected) {
  const response = await fetch(new URL("/__identity", APP_URL), { signal: AbortSignal.timeout(3000) });
  const body = await response.json();
  const seed = typeof body.seed === "string" ? body.seed : "default";
  if ((expected === TWO_BUGS_SEED) !== (seed === TWO_BUGS_SEED)) {
    throw new StepError("app-seed", `${APP_URL} runs seed "${seed}"; ${expected === TWO_BUGS_SEED ? `--two-bugs needs the app started with --seed ${TWO_BUGS_SEED}` : `the default mode needs an app without --seed ${TWO_BUGS_SEED}`}`);
  }
}

async function main() {
  console.log(`demo:verify  app ${APP_URL}  repo ${REPO_PATH}  runner :${DAEMON_PORT}`);
  await ensureDaemon();
  await requireAppSeed(TWO_BUGS ? TWO_BUGS_SEED : "default");
  await call("run recover", { repoPath: REPO_PATH });
  if (CALIBRATE) await calibrate();
  if (TWO_BUGS) {
    const rows = await runPipeline({ label: "two-bugs", fixes: [{ bug: COUPON_BUG, diffFile: COUPON_BUG.goodDiff }, { bug: CABLE_TRAY_BUG, diffFile: CABLE_TRAY_BUG.goodDiff }] });
    console.log("\n| patch | verdict | report |\n| --- | --- | --- |");
    for (const row of rows) console.log(`| ${row.patch} | ${row.verdict} | ${row.reportPath} |`);
    if (!rows.every((row) => row.verdict === "verified")) {
      console.error("\nUnexpected result: both good patches should be verified.");
      return 1;
    }
    return 0;
  }
  const rows = [];
  rows.push(...await runPipeline({ label: "good", fixes: [{ bug: COUPON_BUG, diffFile: "good.diff" }] }));
  rows.push(...await runPipeline({ label: "regression", fixes: [{ bug: COUPON_BUG, diffFile: "regression.diff" }] }));
  console.log("\n| patch | verdict | report |\n| --- | --- | --- |");
  for (const row of rows) console.log(`| ${row.patch} | ${row.verdict} | ${row.reportPath} |`);
  const expected = rows[0].verdict === "verified" && rows[1].verdict.startsWith("unverified");
  if (!expected) {
    console.error("\nUnexpected result: the good patch should be verified and the regression patch unverified.");
    return 1;
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`demo:verify failed [${error.code ?? "error"}] ${error.message}`);
    process.exit(1);
  },
);
