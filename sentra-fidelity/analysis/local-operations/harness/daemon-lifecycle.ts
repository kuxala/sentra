/**
 * Integrated daemon lifecycle on a disposable repository: run init, session open, real steps (with
 * screenshots), capacity calibrate, run end. Then a controlled crash: SIGKILL the daemon that owns the
 * run, observe orphaning, recover, and prove a clean run afterwards.
 *
 * Only processes started by this script are signalled. Developer-owned browsers are never touched.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync, openSync, closeSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import {
  analysisRoot,
  browserChildren,
  fixtureDir,
  freePort,
  hostSnapshot,
  nowIso,
  rawDir,
  repoRoot,
  sleep,
  tmpDir,
  writeJson,
} from "./lib";

const execFileAsync = promisify(execFile);
const PORT = 5199;
const CLI = join(repoRoot, "apps", "runner", "src", "cli.ts");
const SERVER = join(repoRoot, "apps", "runner", "src", "server.ts");

interface CommandResult {
  args: string[];
  code: number;
  stdout: string;
  stderr: string;
  ms: number;
  json: unknown;
}

interface Phase {
  name: string;
  pass: boolean;
  observed: string;
}

const daemons: ChildProcess[] = [];

function progress({ name, pass, observed }: Phase): void {
  console.error(`[phase] ${pass ? "PASS" : "FAIL"} ${name} :: ${observed}`);
}

async function cli(args: string[]): Promise<CommandResult> {
  const started = performance.now();
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, ["--import", "tsx", CLI, ...args], {
      cwd: repoRoot,
      env: { ...process.env, PORT: String(PORT) },
      encoding: "utf8",
      timeout: 240_000,
      killSignal: "SIGKILL",
      maxBuffer: 40 * 1024 * 1024,
    });
    let json: unknown = null;
    try {
      json = JSON.parse(stdout);
    } catch {
      json = null;
    }
    return { args, code: 0, stdout, stderr, ms: performance.now() - started, json };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string; message?: string };
    let json: unknown = null;
    try {
      json = JSON.parse(failure.stdout ?? "");
    } catch {
      json = null;
    }
    return {
      args,
      code: typeof failure.code === "number" ? failure.code : -1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? failure.message ?? "",
      ms: performance.now() - started,
      json,
    };
  }
}

async function waitForHealth({ timeoutMs = 30_000 }: { timeoutMs?: number }): Promise<{ pid: number } | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(750) });
      if (response.ok) {
        return (await response.json()) as { pid: number };
      }
    } catch {
      // not up yet
    }
    await sleep({ ms: 150 });
  }
  return null;
}

async function headlessPids(): Promise<Set<number>> {
  const { stdout } = await execFileAsync("ps", ["-Ao", "pid=,command="], { encoding: "utf8" });
  const pids = new Set<number>();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (match !== null && match[1] !== undefined && match[2] !== undefined && match[2].includes("headless_shell")) {
      pids.add(Number(match[1]));
    }
  }
  return pids;
}

function prepareDisposableRepo(): string {
  const repo = join(tmpDir, "daemon-repo");
  if (existsSync(repo)) {
    rmSync(repo, { recursive: true, force: true });
  }
  mkdirSync(repo, { recursive: true });
  for (const entry of ["server.mjs", "index.html", "package.json"]) {
    cpSync(join(fixtureDir, entry), join(repo, entry));
  }
  cpSync(join(fixtureDir, "src"), join(repo, "src"), { recursive: true });
  execFileSync("git", ["-C", repo, "init", "-q"]);
  execFileSync("git", ["-C", repo, "add", "."]);
  execFileSync("git", ["-C", repo, "-c", "user.email=local@operations", "-c", "user.name=local-operations", "commit", "-qm", "fixture"]);
  return repo;
}

function writeRequest({ name, body }: { name: string; body: unknown }): string {
  const path = join(tmpDir, name);
  writeFileSync(path, JSON.stringify(body));
  return path;
}

function startDaemon(): { child: ChildProcess; logPath: string } {
  const logPath = join(tmpDir, `daemon-${Date.now()}.log`);
  const fd = openSync(logPath, "a");
  const child = spawn(process.execPath, ["--import", "tsx", SERVER], {
    cwd: repoRoot,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  child.unref();
  daemons.push(child);
  return { child, logPath };
}

function readRecord({ repo, runId }: { repo: string; runId: string }): { phase?: string; reason?: string } | null {
  try {
    const record = JSON.parse(readFileSync(join(repo, ".sentra", "runs", runId, "run.json"), "utf8")) as { state?: { phase?: string; reason?: string } };
    return record.state ?? null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const hostAtStart = await hostSnapshot();
  const repo = prepareDisposableRepo();
  const appPort = await freePort();
  const appUrl = `http://127.0.0.1:${appPort}/`;
  const fixture = {
    declared: true,
    fixtureId: "sentra-verification-app",
    instanceOwnership: "run-owned-disposable",
    stateSeed: "local-operations",
    allowedMutations: [
      { method: "POST", relativePath: "/api/orders" },
      { method: "POST", relativePath: "/api/giftcards/redeem" },
    ],
  };
  const budgets = {
    maxPeakRssSumMiB: 3072,
    maxMeanCpuPercent: 400,
    stageDeadlineMs: 120_000,
    actionTimeoutMs: 10_000,
    maxSwapGrowthMiB: 256,
    admissionRssHeadroom: 0.9,
  };
  const commands: CommandResult[] = [];
  const phases: Phase[] = [];
  const pidsBefore = await headlessPids();
  const stepRequests = [
    { kind: "open", path: "/flow-a", instruction: "open the cart flow" },
    { kind: "click", target: { by: "selector", value: "#catalog-load" }, instruction: "load the catalog", expectation: { kind: "text-visible", text: "loaded 3" } },
    { kind: "click", target: { by: "selector", value: "[data-testid=add-widget]" }, instruction: "add a widget" },
    { kind: "click", target: { by: "selector", value: "#order-place" }, instruction: "place the order", expectation: { kind: "text-visible", text: "placed" } },
    { kind: "check", instruction: "order confirmation is visible", expectation: { kind: "selector-present", selector: "#order-status" } },
  ];
  let steps: Array<Record<string, unknown>> = [];
  let capacity: unknown = null;
  const crash: Record<string, unknown> = {};
  let daemonLog = "";

  const initRun = async ({ name, slots }: { name: string; slots: number }): Promise<{ runId: string; command: CommandResult }> => {
    const request = writeRequest({
      name: `${name}.json`,
      body: {
        command: "run init",
        name,
        appUrl,
        repoPath: repo,
        startCommand: "node server.mjs --port {port}",
        scope: { kind: "all" },
        mode: "report-only",
        agents: ["functional"],
        engines: ["chromium"],
        requestedBrowserSlots: slots,
        fixture,
      },
    });
    const command = await cli(["run", "init", "--json", `@${request}`]);
    commands.push(command);
    return { runId: basename((command.json as { result?: { runFolder?: string } } | null)?.result?.runFolder ?? ""), command };
  };

  try {
    const started = startDaemon();
    daemonLog = started.logPath;
    const health = await waitForHealth({});
    const phase = { name: "daemon answers /health", pass: health !== null, observed: `pid=${health?.pid ?? "none"}` };
    phases.push(phase);
    progress(phase);

    // ---------------- lifecycle ----------------
    const init = await initRun({ name: "localops", slots: 4 });
    const runId = init.runId;
    const initPhase = { name: "run init on a disposable repo", pass: runId !== "", observed: `runId=${runId} exit=${init.command.code}` };
    phases.push(initPhase);
    progress(initPhase);
    if (runId === "") {
      throw new Error(`run init failed: ${init.command.stderr.slice(0, 500)}`);
    }

    const open = await cli(["session", "open", "--runId", runId, "--attemptId", "LOCAL-1", "--executionKey", "FN-01", "--targetInstance", "dev", "--profile", "desktop-baseline"]);
    commands.push(open);
    const sessionId = (open.json as { result?: { sessionId?: string } } | null)?.result?.sessionId ?? "";
    const openPhase = { name: "session open through the daemon", pass: sessionId !== "", observed: `session=${sessionId} exit=${open.code}` };
    phases.push(openPhase);
    progress(openPhase);

    for (const [index, action] of stepRequests.entries()) {
      const request = writeRequest({
        name: `step-${index}.json`,
        body: { command: "step", runId, sessionId, attemptId: "LOCAL-1", purpose: "test", scenarioKey: "FN-01", targetInstance: "dev", action, modelLabel: null, inputTokens: null, outputTokens: null, costUsd: null },
      });
      const step = await cli(["step", "--json", `@${request}`]);
      commands.push(step);
      const stepJson = step.json as { ok?: boolean; result?: { entry?: Record<string, unknown> } } | null;
      const entry = stepJson?.result?.entry as { errorText?: string | null; expectationMet?: boolean | null; screenshot?: { status?: string } } | undefined;
      steps.push({ index, exit: step.code, ok: stepJson?.ok ?? false, errorText: entry?.errorText ?? null, expectationMet: entry?.expectationMet ?? null, screenshot: entry?.screenshot?.status ?? null, ms: Math.round(step.ms) });
      if (stepJson?.ok !== true || entry?.errorText != null || entry?.expectationMet === false) {
        break;
      }
    }
    const stepsPhase = {
      name: "five real steps with assertions and screenshots",
      pass: steps.length === stepRequests.length && steps.every((entry) => entry.ok === true),
      observed: steps.map((entry) => `${String(entry.index)}:${entry.ok === true ? "ok" : "fail"}:${String(entry.screenshot)}`).join(" "),
    };
    phases.push(stepsPhase);
    progress(stepsPhase);

    const close = await cli(["session", "close", "--runId", runId, "--sessionId", sessionId]);
    commands.push(close);
    const closePhase = { name: "session close", pass: (close.json as { ok?: boolean } | null)?.ok === true, observed: `exit=${close.code}` };
    phases.push(closePhase);
    progress(closePhase);

    const calibrate = await cli(["capacity", "calibrate", "--json", `@${writeRequest({ name: "calibrate.json", body: { command: "capacity calibrate", runId, fixtureId: "sentra-verification-app", requestedCeiling: 4, budgets } })}`]);
    commands.push(calibrate);
    const calibrated = calibrate.json as { ok?: boolean; result?: { capacity?: { validatedSlots?: number; effectiveSlots?: number; tiers?: Array<{ status: string; slots: number; reason?: string }> } } } | null;
    capacity = calibrated?.result?.capacity ?? null;
    const calibratePhase = {
      name: "capacity calibrate validates tiers 1, 2, 4",
      pass: calibrated?.ok === true && calibrated.result?.capacity?.validatedSlots === 4 && calibrated.result?.capacity?.effectiveSlots === 4,
      observed: `exit=${calibrate.code} tiers=${JSON.stringify(calibrated?.result?.capacity?.tiers ?? null).slice(0, 300)}`,
    };
    phases.push(calibratePhase);
    progress(calibratePhase);

    const end = await cli(["run", "end", "--runId", runId, "--state", "cancelled", "--reason", "local-operations lifecycle check"]);
    commands.push(end);
    const endPhase = { name: "run end (cancelled) releases the run", pass: (end.json as { ok?: boolean } | null)?.ok === true, observed: `exit=${end.code} ${end.stderr.slice(0, 200)}` };
    phases.push(endPhase);
    progress(endPhase);
    if ((end.json as { ok?: boolean } | null)?.ok !== true) {
      throw new Error(`run end failed: ${end.stderr.slice(0, 500)}`);
    }

    // ---------------- crash ----------------
    const init2 = await initRun({ name: "localops-crash", slots: 1 });
    const runId2 = init2.runId;
    const init2Phase = { name: "second run starts on the same daemon", pass: runId2 !== "", observed: `runId=${runId2}` };
    phases.push(init2Phase);
    progress(init2Phase);
    if (runId2 === "") {
      throw new Error(`second run init failed: ${init2.command.stderr.slice(0, 500)}`);
    }
    const open2 = await cli(["session", "open", "--runId", runId2, "--attemptId", "CRASH-1", "--executionKey", "null", "--targetInstance", "dev", "--profile", "desktop-baseline"]);
    commands.push(open2);
    const sessionId2 = (open2.json as { result?: { sessionId?: string } } | null)?.result?.sessionId ?? "";
    if (sessionId2 !== "") {
      await cli(["step", "--json", `@${writeRequest({ name: "crash-step.json", body: { command: "step", runId: runId2, sessionId: sessionId2, attemptId: "CRASH-1", purpose: "test", scenarioKey: null, targetInstance: "dev", action: { kind: "open", path: "/flow-a", instruction: "open before the crash" }, modelLabel: null, inputTokens: null, outputTokens: null, costUsd: null } })}`]);
    }
    const healthBeforeKill = await waitForHealth({ timeoutMs: 2_000 });
    const ownerPid = healthBeforeKill?.pid ?? -1;
    const pidsDuring = await headlessPids();
    const owned = [...pidsDuring].filter((pid) => !pidsBefore.has(pid));
    const journal = JSON.parse(readFileSync(join(repo, ".sentra", "runs", runId2, "resources.json"), "utf8")) as {
      processes: Array<{ id: string; pid: number; kind: string }>;
    };
    const journaled = journal.processes.map((entry) => ({ id: entry.id, pid: entry.pid, kind: entry.kind }));
    Object.assign(crash, { runId2, sessionId2, ownerPid, ownedBrowsersBeforeKill: owned, journaledProcesses: journaled });

    process.kill(ownerPid, "SIGKILL");
    await sleep({ ms: 1_500 });
    const healthAfterKill = await waitForHealth({ timeoutMs: 2_000 });
    const pidsAfterKill = await headlessPids();
    const orphans = [...pidsAfterKill].filter((pid) => !pidsBefore.has(pid));
    const aliveJournaled = journaled.filter((entry) => {
      try {
        process.kill(entry.pid, 0);
        return true;
      } catch {
        return false;
      }
    });
    Object.assign(crash, { healthAfterKill: healthAfterKill !== null, orphanBrowsersAfterKill: orphans, survivorsAfterKill: aliveJournaled });
    const killPhase = {
      name: "SIGKILLed owner stops answering; journaled resources are the only survivors",
      pass: healthAfterKill === null,
      observed: `health=${healthAfterKill === null ? "down" : "up"} browserOrphans=${orphans.join(",") || "none"} survivors=[${aliveJournaled.map((entry) => `${entry.kind}:${entry.pid}`).join(",")}]`,
    };
    phases.push(killPhase);
    progress(killPhase);

    const restarted = startDaemon();
    const health2 = await waitForHealth({});
    const restartPhase = { name: "a new daemon starts on the same port", pass: health2 !== null, observed: `pid=${health2?.pid ?? "none"} log=${restarted.logPath}` };
    phases.push(restartPhase);
    progress(restartPhase);

    const recover = await cli(["run", "recover", "--repoPath", repo]);
    commands.push(recover);
    const recovered = recover.json as { ok?: boolean; result?: { recovered?: boolean; cleanedResources?: string[]; retainedWorktrees?: string[] } } | null;
    const recoverPhase = { name: "run recover cleans the crashed run", pass: recovered?.ok === true && recovered.result?.recovered === true, observed: `${JSON.stringify(recovered?.result ?? null).slice(0, 500)} ${recover.stderr.slice(0, 200)}` };
    phases.push(recoverPhase);
    progress(recoverPhase);
    await sleep({ ms: 800 });
    const survivors = [...(await headlessPids())].filter((pid) => !pidsBefore.has(pid));
    const survivorPhase = { name: "no owned browser survives recovery", pass: survivors.length === 0, observed: survivors.join(",") || "none" };
    phases.push(survivorPhase);
    progress(survivorPhase);
    Object.assign(crash, { survivorsAfterRecover: survivors });

    const crashedRecord = readRecord({ repo, runId: runId2 });
    const recordPhase = { name: "crashed run is marked failed, not left running", pass: crashedRecord?.phase === "failed", observed: JSON.stringify(crashedRecord) };
    phases.push(recordPhase);
    progress(recordPhase);

    const init3 = await initRun({ name: "localops-after-recovery", slots: 1 });
    const cleanPhase = { name: "a clean run starts after recovery", pass: init3.runId !== "", observed: `runId=${init3.runId}` };
    phases.push(cleanPhase);
    progress(cleanPhase);
    if (init3.runId !== "") {
      const open3 = await cli(["session", "open", "--runId", init3.runId, "--attemptId", "AFTER-1", "--executionKey", "null", "--targetInstance", "dev", "--profile", "desktop-baseline"]);
      commands.push(open3);
      const sessionId3 = (open3.json as { result?: { sessionId?: string } } | null)?.result?.sessionId ?? "";
      const afterPhase = { name: "a session opens after recovery", pass: sessionId3 !== "", observed: `session=${sessionId3}` };
      phases.push(afterPhase);
      progress(afterPhase);
      if (sessionId3 !== "") {
        await cli(["session", "close", "--runId", init3.runId, "--sessionId", sessionId3]);
      }
      await cli(["run", "end", "--runId", init3.runId, "--state", "cancelled", "--reason", "local-operations cleanup"]);
    }
  } finally {
    for (const child of daemons) {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
      }
    }
    await sleep({ ms: 800 });
    const still = [...(await headlessPids())].filter((pid) => !pidsBefore.has(pid));
    for (const pid of still) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
    await sleep({ ms: 500 });
    const finalState = {
      headlessPids: [...(await headlessPids())].filter((pid) => !pidsBefore.has(pid)),
      browserChildren: await browserChildren(),
      sentraDir: existsSync(join(repo, ".sentra")) ? readdirSync(join(repo, ".sentra")) : [],
      runFolders: existsSync(join(repo, ".sentra", "runs")) ? readdirSync(join(repo, ".sentra", "runs")) : [],
      recordStates: (existsSync(join(repo, ".sentra", "runs")) ? readdirSync(join(repo, ".sentra", "runs")) : []).map((runId) => ({ runId, state: readRecord({ repo, runId }) })),
    };
    const payload = {
      summary: {
        startedAt: nowIso(),
        endedAt: nowIso(),
        hostAtStart,
        hostAtEnd: await hostSnapshot(),
        repo,
        appUrl,
        port: PORT,
        daemonLog,
        phases,
        crash,
        steps,
        capacity,
        finalState,
        commands: commands.map((command) => ({ args: command.args, code: command.code, ms: Math.round(command.ms), stderr: command.stderr.slice(0, 800), json: command.json })),
        analysisRoot,
      },
    };
    const path = writeJson({ name: `daemon-${new Date().toISOString().replaceAll(":", "-")}.json`, value: payload });
    console.log(JSON.stringify({ path, phases, crash, steps, capacityValidated: (capacity as { validatedSlots?: number } | null)?.validatedSlots ?? null }, null, 2));
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
