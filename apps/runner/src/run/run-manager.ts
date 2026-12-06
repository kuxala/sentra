import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { NO_BUGS_SKIPPABLE_PHASES, NO_GIT_COMMIT, NO_GIT_STATUS, RunConfigSchema, RunRecordSchema, TriageFileSchema } from "@sentra/contracts";
import type {
  ActiveRunPhase,
  BrowserProfile,
  CapacityBudgets,
  CapacityResult,
  FixtureDeclaration,
  PortBinding,
  ProfileRef,
  RunConfig,
  RunRecord,
  RunStackOwnership,
  RunnerCommand,
  RunnerRequest,
  RunnerResponse,
  SourceDriftObservation,
  SourceFingerprint,
  TargetMode,
  TerminalState,
} from "@sentra/contracts";
import { resolveLaunchMode } from "../browser/local-browser";
import type { BrowserPool, PoolHooks } from "../browser/pool";
import type { ExecutionSession } from "../browser/execution-session";
import type { SessionHooks, SessionManager } from "../browser/session-manager";
import { canonicalPathSync, samePath } from "../instances/fs-paths";
import { readRepoConfig, repoAppsOf } from "./repo-config";
import { downPorts, findFreePort, probeApp, probeExtraOrigins, warmRoutes, runPreStartCheck, startCommandProcess, substitutePort, waitForApp, waitForPorts } from "./app-health";
import { calibrationWorkloadHash, runCalibration } from "./calibration";
import { capacityCacheKey, findCachedCapacity, findMachineCapacity, reuseCapacityForRun, storeCachedCapacity } from "./capacity-cache";
import type { MachineCapacity } from "./capacity-cache";
import {
  collectMachine,
  computeCapacityFingerprint,
  createUncalibratedCapacity,
  effectiveSlotsFor,
  readPinnedChromiumVersion,
  validatedTierSlots,
  writeCapacityFile,
} from "./capacity";
import { resolveDiffScope, writeDiffArtifacts } from "./diff-scope";
import type { ResolvedDiffScope } from "./diff-scope";
import { locateRunOnDisk } from "./locate-on-disk";
import { RunLimitsController } from "./limits";
import { breakStaleLock, currentOwner, heartbeatLock, judgeLock, LOCK_HEARTBEAT_INTERVAL_MS, releaseLock, tryAcquireLock } from "./lock";
import type { LockOwner } from "./lock";
import { failure, success } from "./outcome";
import type { Failure, Outcome } from "./outcome";
import { acquireVision } from "../vision/vision-service";
import { REPO_RUN_IN_PROGRESS_MESSAGE, resolveRunProfiles, usesPortPlaceholder, validateInitRequest } from "./preflight";
import type { ProfileEntry, ProfilesDocument, RunInitRequest, ValidatedInit } from "./preflight";
import { ownedGroupId } from "./platform";
import { descendantsOf, readProcessIdentity, readProcessTableSync } from "./process-identity";
import { recoverRepo } from "./recovery";
import { ensureSentraExcluded, readGitStatus, readHeadSha, resolveRepo } from "./repo";
import { cleanupOwnedResources, engineProcessId, ResourceJournal, stopJournaledProcess, systemProcessControl } from "./resources";
import type { CleanupReport, ProcessControl, WorktreeRemover } from "./resources";
import { sentraTreeWorktreeRemover } from "./resources";
import { appendSlotWait, createRunFolderTree, recordStackWait, readJsonFile, recordPhaseTransition, runIdFor, runPathsFor, writeJsonAtomic } from "./run-folder";
import type { RunPaths } from "./run-folder";
import { SchedulerError, SlotScheduler } from "./scheduler";
import type { AdmissionEvent, SlotLease, SlotWorkClass } from "./scheduler";
import { computeSourceFingerprint, observeSourceDrift } from "./source-fingerprint";
import type { SourceManifest } from "./source-fingerprint";
import { sampleProcessTree } from "./telemetry";

type RequestFor<Command extends RunnerCommand> = Extract<RunnerRequest, { command: Command }>;
type ResultFor<Command extends RunnerCommand> = Extract<RunnerResponse, { command: Command; ok: true }>["result"];

const TERMINAL_PHASES: readonly string[] = ["finished", "failed", "cancelled", "timed-out"];
const PRESSURE_POLL_MS = 2_000;
const BROWSER_COMMAND = /headless_shell|chrom/i;

export interface RunManagerParams {
  pool: BrowserPool;
  sessions: SessionManager;
  now?: () => Date;
  control?: ProcessControl;
  worktrees?: WorktreeRemover;
  heartbeatIntervalMs?: number;
  /** Repos searched on disk for runs this daemon did not end (restart). Defaults to the daemon's cwd. */
  searchRepoPaths?: readonly string[];
}

/** Where a run lives, kept for the daemon's lifetime so later commands (report, metrics) can find it. */
export interface RunLocation {
  runId: string;
  repoPath: string;
  paths: RunPaths;
}

/** Live handles for in-daemon consumers (P4 executor, P7 harness, P8 instances). */
export interface ActiveRunView {
  config: RunConfig;
  paths: RunPaths;
  scheduler: SlotScheduler;
  limits: RunLimitsController;
  journal: ResourceJournal;
}

interface ActiveRun {
  runId: string;
  config: RunConfig | null;
  paths: RunPaths;
  owner: LockOwner;
  journal: ResourceJournal;
  limits: RunLimitsController;
  scheduler: SlotScheduler;
  profiles: ProfileEntry[];
  manifest: SourceManifest;
  capacity: CapacityResult;
  engineProcessIds: string[];
  /** Engine process id -> pool launch key, so stopping one browser removes only its own processes. */
  engineLaunchKeys: Map<string, string>;
  sessionLeases: Map<string, SlotLease>;
  heartbeat: NodeJS.Timeout | null;
  deadlineTimer: NodeJS.Timeout | null;
  graceTimer: NodeJS.Timeout | null;
  pressureTimer: NodeJS.Timeout | null;
  finishing: Promise<CleanupReport> | null;
  stopping: Promise<void> | null;
  calibrating: boolean;
  developerOwnedApp: boolean;
  /** Set when `run init` started the stack in the background; `run ready` awaits it. */
  stackReady: Promise<StackOutcome> | null;
}

type StackOutcome = { ok: true } | { ok: false; code: string; reason: string };

/** A read-only crawl that temporarily needs more browser contexts than the checks do. */
export interface ReadOnlyCrawlTask<Result> {
  runId: string;
  /** Worker count to admit for the crawl; the scheduler and pool are raised to it and restored afterwards. */
  slots: number;
  task: () => Promise<Result>;
}

interface StartupInputs {
  validated: ValidatedInit;
  request: RunInitRequest;
  journal: ResourceJournal;
  paths: RunPaths;
  signal: AbortSignal;
}

const READY_PORTS_TIMEOUT_MS = 180_000;
const PRE_START_CHECK_TIMEOUT_MS = 60_000;

interface FixedStackInputs extends StartupInputs {
  readyPorts: number[];
}

type StartupResult = { ok: true; portBinding: PortBinding; developerOwnedApp: boolean } | { ok: false; code: string; reason: string };

export interface PreparedSession {
  appUrl: string;
  fixture: FixtureDeclaration;
  targetMode: TargetMode;
  allowWrites: boolean;
  extraOrigins: string[];
  allowLocalWrites: boolean;
  lease: SlotLease;
}

/** What `session open` needs from the active run. Implemented by `RunManager`. */
export interface SessionRunAccess {
  prepareSession(params: {
    runId: string;
    profile: BrowserProfile;
    executionKey: string | null;
  }): Promise<Outcome<PreparedSession>>;
  sessionOpened(params: { sessionId: string; lease: SlotLease }): void;
  sessionFailed(params: { lease: SlotLease }): void;
  sessionClosed(params: { sessionId: string }): void;
}

function plannedPhases({ mode }: { mode: RunConfig["mode"] }): ActiveRunPhase[] {
  const always: ActiveRunPhase[] = ["preparing", "mapping", "testing", "triage", "reproducing"];
  return mode === "fix" ? [...always, "fixing", "verifying", "reporting"] : [...always, "reporting"];
}

interface TriageConfirmedNoneParams {
  triageJson: string;
}

/** True when triage.json is absent (nothing failed) or parses and holds no confirmed result. */
export function triageConfirmedNone({ triageJson }: TriageConfirmedNoneParams): boolean {
  if (!existsSync(triageJson)) {
    return true;
  }
  try {
    const parsed = TriageFileSchema.safeParse(JSON.parse(readFileSync(triageJson, "utf8")));
    return parsed.success && parsed.data.results.every((result) => result.outcome !== "confirmed");
  } catch {
    return false;
  }
}

function isTerminal({ record }: { record: RunRecord }): boolean {
  return TERMINAL_PHASES.includes(record.state.phase);
}

interface RunRootParams {
  request: RunInitRequest;
  targetMode: TargetMode;
}

type RunRootResult = { ok: true; repoPath: string } | { ok: false; code: string; reason: string };

/**
 * A local run starts from a git repository, which owns the lock, the fingerprint and the worktree. A public
 * run starts no app and reads no source, so the folder only has to exist: no `.git` is expected.
 */
async function resolveRunRoot({ request, targetMode }: RunRootParams): Promise<RunRootResult> {
  if (targetMode === "public") {
    try {
      return { ok: true, repoPath: canonicalPathSync({ path: request.repoPath }) };
    } catch {
      return { ok: false, code: "repo-path-not-found", reason: `${request.repoPath} does not exist` };
    }
  }
  const resolved = await resolveRepo({ repoPath: request.repoPath });
  return resolved.ok ? resolved : { ok: false, code: "not-a-git-repo", reason: resolved.reason };
}

interface PublicSourceSnapshot {
  fingerprint: SourceFingerprint;
  manifest: SourceManifest;
}

/** A public run hashed no source: the sentinel says so instead of pretending the tree is clean. */
function publicSourceSnapshot(): PublicSourceSnapshot {
  return {
    fingerprint: { hash: NO_GIT_COMMIT, includesTracked: false, includesUntracked: false, exclusions: [".git", ".sentra"] },
    manifest: {},
  };
}

interface InitLockedParams {
  request: RunInitRequest;
  validated: ValidatedInit;
  repoPath: string;
  /** This machine's cached capacity (local runs only), or null. */
  machineCapacity: MachineCapacity | null;
  /** Resolved diff scope (`--scope diff`), or null. */
  diff: ResolvedDiffScope | null;
}

interface WithVisionParams {
  request: RunInitRequest;
}

/** `localModel: off` => no vision; an explicit `visionUrl` wins; otherwise the local vision service is acquired. */
async function withVision({ request }: WithVisionParams): Promise<RunInitRequest> {
  if (request.localModel === "off") {
    return { ...request, visionUrl: null, visionUnavailableReason: "off" };
  }
  if (request.visionUrl !== undefined && request.visionUrl !== null) {
    return request;
  }
  const vision = await acquireVision();
  return vision.kind === "ready"
    ? { ...request, visionUrl: vision.url, visionUnavailableReason: null }
    : { ...request, visionUrl: null, visionUnavailableReason: vision.reason };
}

export class RunManager implements SessionRunAccess {
  private readonly pool: BrowserPool;
  private readonly sessions: SessionManager;
  private readonly now: () => Date;
  private readonly control: ProcessControl;
  private readonly worktrees: WorktreeRemover;
  private readonly heartbeatIntervalMs: number;
  private active: ActiveRun | null = null;
  private starting = false;
  private ownerCache: LockOwner | null = null;
  private readonly ended = new Map<string, RunLocation>();
  private readonly searchRepoPaths: readonly string[];

  constructor({ pool, sessions, now = () => new Date(), control = systemProcessControl, worktrees = sentraTreeWorktreeRemover, heartbeatIntervalMs = LOCK_HEARTBEAT_INTERVAL_MS, searchRepoPaths = [process.cwd()] }: RunManagerParams) {
    this.searchRepoPaths = searchRepoPaths;
    this.pool = pool;
    this.sessions = sessions;
    this.now = now;
    this.control = control;
    this.worktrees = worktrees;
    this.heartbeatIntervalMs = heartbeatIntervalMs;
  }

  // -------------------------------------------------------------------------
  // Queries for other modules
  // -------------------------------------------------------------------------

  activeRunId(): string | null {
    return this.active?.runId ?? null;
  }

  /** Location of the active run or of one this daemon ended; null for an unknown id. */
  locateRun({ runId }: { runId: string }): RunLocation | null {
    if (this.active?.runId === runId) {
      return { runId, repoPath: this.active.paths.repoPath, paths: this.active.paths };
    }
    const ended = this.ended.get(runId);
    if (ended !== undefined) {
      return ended;
    }
    const candidateRepoPaths = [...new Set([...this.searchRepoPaths, ...[...this.ended.values()].map((location) => location.repoPath)])];
    const found = locateRunOnDisk({ runId, repoPaths: candidateRepoPaths });
    return found === null ? null : { runId, repoPath: found.paths.repoPath, paths: found.paths };
  }

  /** Live handles of the active run; null when `runId` is not the active run or setup has not finished. */
  activeRunView({ runId }: { runId: string }): ActiveRunView | null {
    const active = this.active;
    if (active === null || active.runId !== runId || active.config === null) {
      return null;
    }
    return { config: active.config, paths: active.paths, scheduler: active.scheduler, limits: active.limits, journal: active.journal };
  }

  /** Ask before starting testing, fixing or verification work. Refused after `run stop` or the deadline. */
  admitWork({ runId }: { runId: string }): Outcome<null> {
    const active = this.active;
    if (active === null || active.runId !== runId) {
      return failure({ code: "run-not-available", message: `run ${runId} is not the active run of this runner` });
    }
    const admission = active.limits.admitWork();
    if (!admission.admitted) {
      void this.enforceStop(active);
      return failure({ code: "run-stopping", message: `run ${runId} is ${admission.kind === "stop" ? "stopped" : "past its deadline"}: ${admission.reason}; no new work` });
    }
    return success(null);
  }

  /**
   * Raises admission to the crawl's worker count for the duration of a read-only map crawl and restores the
   * previous scheduler and pool limits in a finally. Mapping runs before any checks, so this never competes
   * with testing work; the raise does not leak into the phases that follow.
   */
  async withReadOnlyCrawlSlots<Result>({ runId, slots, task }: ReadOnlyCrawlTask<Result>): Promise<Result> {
    const active = this.requireActive({ runId });
    if (isFailure(active)) {
      throw new Error(active.error.message);
    }
    const crawlSlots = Math.max(1, Math.min(50, Math.floor(slots)));
    const previousSlots = active.scheduler.stats().effectiveSlots;
    const previousPoolLimit = this.pool.stats().slotLimit;
    active.scheduler.setEffectiveSlots({ slots: crawlSlots, reason: `map crawl admits ${crawlSlots} parallel worker(s)` });
    this.pool.setSlotLimit(crawlSlots);
    try {
      return await task();
    } finally {
      // Only undo our own raise. A limit lowered meanwhile (resource pressure) stays lowered.
      const schedulerNow = active.scheduler.stats().effectiveSlots;
      const poolNow = this.pool.stats().slotLimit;
      active.scheduler.setEffectiveSlots({
        slots: schedulerNow === crawlSlots ? previousSlots : Math.min(previousSlots, schedulerNow),
        reason: `map crawl ended; back to ${previousSlots} slot(s)`,
      });
      this.pool.setSlotLimit(poolNow === crawlSlots ? previousPoolLimit : Math.min(previousPoolLimit, poolNow));
    }
  }

  /** Observed source drift against the fingerprint recorded at init; persists it to `run.json`. */
  async checkSourceDrift({ runId }: { runId: string }): Promise<Outcome<SourceDriftObservation>> {
    const active = this.active;
    if (active === null || active.runId !== runId || active.config === null) {
      return failure({ code: "run-not-available", message: `run ${runId} is not the active run of this runner` });
    }
    if (active.config.commitSha === NO_GIT_COMMIT) {
      return failure({ code: "not-a-git-repo", message: "source drift needs a git repository; this public run records no source fingerprint" });
    }
    const observation = await observeSourceDrift({
      repoPath: active.paths.repoPath,
      expected: active.config.sourceFingerprint,
      expectedManifest: active.manifest,
      now: this.now(),
    });
    this.updateRecord({ paths: active.paths, mutate: (record) => ({ ...record, sourceDrift: observation }) });
    return success(observation);
  }

  // -------------------------------------------------------------------------
  // Hooks the daemon wires into the pool and the session manager
  // -------------------------------------------------------------------------

  readonly poolHooks: PoolHooks = {
    onEngineStarted: ({ engine, launchKey }) => {
      const active = this.active;
      if (active === null) {
        return;
      }
      // Playwright exposes no browser PID, so the engine is found as the browser-family child of this runner.
      try {
        const rows = descendantsOf({ rows: readProcessTableSync(), rootPid: process.pid }).filter((row) => row.parentPid === process.pid && BROWSER_COMMAND.test(row.command));
        for (const row of rows) {
          const identity = readProcessIdentity({ pid: row.pid });
          if (identity === null) {
            continue;
          }
          const id = engineProcessId({ engine, pid: row.pid });
          // A second browser start rescans every browser child; skip the ones an earlier start already journaled.
          if (active.engineProcessIds.includes(id)) {
            continue;
          }
          active.journal.addProcess({
            process: { id, pid: row.pid, processGroupId: ownedGroupId({ pid: row.pid, processGroupId: identity.processGroupId }), startedAt: identity.startedAt, kind: "engine", command: row.command.slice(0, 500) },
          });
          active.engineProcessIds.push(id);
          active.engineLaunchKeys.set(id, launchKey);
        }
      } catch {
        // Journaling the engine is best effort; a missing entry only means recovery cannot name it.
      }
    },
    onContextOpened: ({ contextId, engine, attemptId, openedAt }) => {
      this.active?.journal.contextOpened({
        entry: { id: contextId, engine, processId: this.active.engineProcessIds[0] ?? null, attemptId, pageCount: 1, openedAt, closedAt: null },
      });
    },
    onContextClosed: ({ contextId, closedAt }) => {
      this.active?.journal.contextClosed({ id: contextId, at: closedAt });
    },
    onEngineStopped: ({ launchKey }) => {
      const active = this.active;
      if (active === null) {
        return;
      }
      const stopped = active.engineProcessIds.filter((id) => active.engineLaunchKeys.get(id) === launchKey);
      active.engineProcessIds = active.engineProcessIds.filter((id) => !stopped.includes(id));
      for (const id of stopped) {
        active.engineLaunchKeys.delete(id);
        active.journal.removeProcess({ id });
      }
    },
  };

  readonly sessionHooks: SessionHooks = {
    opened: (session) => this.journalConditionControls({ session }),
    closed: ({ session }) => {
      const active = this.active;
      if (active !== null && session.runId === active.runId) {
        active.journal.conditionControlsReset({ attemptId: session.attemptId, at: this.now().toISOString() });
      }
    },
  };

  private journalConditionControls({ session }: { session: ExecutionSession }): void {
    const active = this.active;
    if (active === null || session.runId !== active.runId) {
      return;
    }
    const { profile } = session;
    const stamp = this.now().toISOString();
    const kinds: Array<"network" | "api" | "cpu" | "timer"> = [];
    if (profile.network.mode !== "normal") {
      kinds.push("network");
    }
    if (profile.apiRules.length > 0) {
      kinds.push("api");
    }
    if (profile.cpuSlowdownRate !== null) {
      kinds.push("cpu");
    }
    if (profile.network.mode === "scheduled-offline" || profile.user.kind !== "normal") {
      kinds.push("timer");
    }
    for (const kind of kinds) {
      active.journal.conditionControlCreated({ entry: { id: `${session.attemptId}-${kind}`, kind, attemptId: session.attemptId, createdAt: stamp, resetAt: null } });
    }
  }

  // -------------------------------------------------------------------------
  // run init
  // -------------------------------------------------------------------------

  async init(initial: RunInitRequest): Promise<Outcome<ResultFor<"run init">>> {
    const validated = validateInitRequest({ request: initial });
    if (!validated.ok) {
      return validated;
    }
    const request = await withVision({ request: initial });
    const resolved = await resolveRunRoot({ request, targetMode: validated.value.targetMode });
    if (!resolved.ok) {
      return failure({ code: resolved.code, message: resolved.reason });
    }
    // P4: a local run reuses this machine's cached validated tier; the cap never rises above that tier.
    const machineCapacity = validated.value.targetMode === "local"
      ? findMachineCapacity({ repoPath: resolved.repoPath, headed: validated.value.headed, now: this.now() })
      : null;
    const withCache = machineCapacity === null ? validated : validateInitRequest({ request, cachedTier: machineCapacity.validatedTier });
    if (!withCache.ok) {
      return withCache;
    }
    if (this.active !== null || this.starting) {
      const sameRepo = this.active !== null && samePath({ left: this.active.paths.repoPath, right: resolved.repoPath });
      return failure({
        code: "run-in-progress",
        message: sameRepo ? REPO_RUN_IN_PROGRESS_MESSAGE : `this runner already executes run ${this.active?.runId ?? "(starting)"}; one active run per runner`,
      });
    }
    let diff: ResolvedDiffScope | null = null;
    if (request.scope.kind === "diff") {
      if (withCache.value.targetMode !== "local") {
        return failure({ code: "diff-scope-local-only", message: "diff scope needs a local repository target" });
      }
      const resolvedDiff = await resolveDiffScope({ repoPath: resolved.repoPath, request: request.scope });
      if (!resolvedDiff.ok) {
        return failure({ code: resolvedDiff.code, message: resolvedDiff.message });
      }
      diff = resolvedDiff.value;
    }
    this.starting = true;
    try {
      return await this.initLocked({ request, validated: withCache.value, repoPath: resolved.repoPath, machineCapacity, diff });
    } finally {
      this.starting = false;
    }
  }

  private ownerIdentity(): LockOwner {
    this.ownerCache ??= currentOwner();
    return this.ownerCache;
  }

  private pickRunId({ repoPath, name }: { repoPath: string; name: string }): string {
    const base = runIdFor({ name, date: this.now() });
    let candidate = base;
    for (let suffix = 2; existsSync(runPathsFor({ repoPath, runId: candidate }).runFolder); suffix += 1) {
      candidate = `${base}-${suffix}`;
    }
    return candidate;
  }

  private async initLocked({ request, validated, repoPath, machineCapacity, diff }: InitLockedParams): Promise<Outcome<ResultFor<"run init">>> {
    const owner = this.ownerIdentity();
    const startedAt = this.now();
    const runId = this.pickRunId({ repoPath, name: validated.name });

    // 1. Lock. A stale lock (dead owner) is recovered first; a live one refuses the run.
    let acquired = tryAcquireLock({ repoPath, runId, owner, now: startedAt });
    if (acquired.kind === "held") {
      const held = acquired.record;
      if (held === null) {
        return failure({ code: "lock-unreadable", message: "`.sentra/run.lock` exists but is not a valid lock record; inspect it by hand" });
      }
      const verdict = judgeLock({ record: held, now: startedAt, ownedByThisDaemon: false });
      if (verdict.status !== "stale") {
        return failure({ code: "run-in-progress", message: REPO_RUN_IN_PROGRESS_MESSAGE });
      }
      const recovered = await recoverRepo({ repoPath, runId: undefined, now: this.now, activeRunId: null, control: this.control, worktrees: this.worktrees });
      if (!recovered.ok) {
        return recovered;
      }
      const unclean = recovered.runs.flatMap((run) => run.retained);
      if (unclean.length > 0 || (!recovered.lockBroken && !breakStaleLock({ repoPath, judged: held }))) {
        return failure({
          code: "recovery-incomplete",
          message: `a previous run's owner died and its resources could not all be cleaned (${unclean.map((entry) => `${entry.id}: ${entry.reason}`).join("; ") || "lock still present"}); run \`run recover\``,
        });
      }
      acquired = tryAcquireLock({ repoPath, runId, owner, now: this.now() });
      if (acquired.kind === "held") {
        return failure({ code: "run-in-progress", message: REPO_RUN_IN_PROGRESS_MESSAGE });
      }
    }

    // 2.. everything after the lock must release it on failure.
    let journal: ResourceJournal | null = null;
    try {
      const publicTarget = validated.targetMode === "public";
      const gitStatus = publicTarget ? NO_GIT_STATUS : await readGitStatus({ repoPath });
      const commitSha = publicTarget ? NO_GIT_COMMIT : await readHeadSha({ repoPath });
      if (!publicTarget) {
        await ensureSentraExcluded({ repoPath });
      }
      const paths = runPathsFor({ repoPath, runId });
      createRunFolderTree({ paths });
      const diffSummary = diff === null ? null : writeDiffArtifacts({ runId, runFolder: paths.runFolder, resolved: diff });

      const resolvedProfiles = resolveRunProfiles({ fixture: validated.fixture, targetMode: validated.targetMode, extraProfiles: request.extraProfiles });
      const profilesDocument: ProfilesDocument = {
        runId,
        resolvedAt: startedAt.toISOString(),
        engines: validated.engines,
        fixture: validated.fixture,
        profiles: resolvedProfiles.entries,
      };
      writeJsonAtomic({ path: paths.profilesJson, value: profilesDocument });

      const { fingerprint, manifest } = publicTarget ? publicSourceSnapshot() : await computeSourceFingerprint({ repoPath });
      writeJsonAtomic({ path: paths.sourceManifestJson, value: manifest });

      journal = ResourceJournal.create({ path: paths.resourcesJson, runId, repoPath, owner, now: this.now });
      const machine = collectMachine({ engineVersion: readPinnedChromiumVersion(), launchMode: resolveLaunchMode({ headed: validated.headed }) });
      const capacity = machineCapacity === null
        ? createUncalibratedCapacity({
          runId,
          requestedCeiling: validated.requestedBrowserSlots,
          machine,
          profileMix: resolvedProfiles.refs,
          now: this.now(),
        })
        : reuseCapacityForRun({ cached: machineCapacity.capacity, runId, now: this.now() });
      writeCapacityFile({ path: paths.capacityJson, capacity });
      const initialSlots = machineCapacity === null
        ? (publicTarget ? 1 : validated.requestedBrowserSlots)
        : effectiveSlotsFor({
          capacity,
          currentFingerprint: computeCapacityFingerprint({
            machine: collectMachine({ engineVersion: capacity.machine.engineVersion, launchMode: capacity.machine.launchMode }),
            profileMix: capacity.profileMix,
            workloadHash: capacity.workload.hash,
          }),
          requestedSlots: validated.requestedBrowserSlots,
        });

      const limits = new RunLimitsController({ limits: validated.limits, startedAtMs: startedAt.getTime(), now: () => this.now().getTime() });
      const buildConfig = (portBinding: PortBinding): RunConfig =>
        RunConfigSchema.parse({
          runId,
          name: validated.name,
          appUrl: validated.appUrl.toString(),
          repoPath,
          targetMode: validated.targetMode,
          allowWrites: validated.allowWrites,
          extraOrigins: validated.extraOrigins,
          allowLocalWrites: validated.allowLocalWrites,
          startCommand: request.startCommand,
          portBinding,
          engines: validated.engines,
          profiles: resolvedProfiles.refs,
          requestedBrowserSlots: validated.requestedBrowserSlots,
          capacityArtifact: { path: paths.capacityJson },
          fixture: validated.fixture,
          browserLocalState: { supported: true },
          scope: diff === null ? request.scope : diff.scope,
          mode: request.mode,
          agents: request.agents,
          commitSha,
          gitStatus,
          sourceFingerprint: fingerprint,
          startedAt: startedAt.toISOString(),
          executionDeadlineAt: new Date(limits.executionDeadlineMs()).toISOString(),
          limits: validated.limits,
          ...(validated.headed ? { headed: true } : {}),
          // Handed over by the CLI; the contract already enforces loopback-only. Absent means null.
          visionUrl: request.visionUrl ?? null,
          visionUnavailableReason: request.visionUnavailableReason ?? null,
        });

      const scheduler = new SlotScheduler({
        effectiveSlots: 1,
        now: this.now,
        onEvent: (event) => this.appendAdmissionEvent({ paths, event }),
        onWait: (wait) => appendSlotWait({ paths, wait }),
      });
      if (initialSlots > 1) {
        const source = capacity.reusedFrom === undefined ? "measured now" : `cached from run ${capacity.reusedFrom.runId}, measured ${capacity.reusedFrom.measuredAt}`;
        const reason = machineCapacity === null
          ? `uncalibrated local run: ${initialSlots} slot(s), lowered on memory pressure`
          : `machine capacity cache validated ${validatedTierSlots({ capacity }).join(", ")} slot tier(s) (${source})`;
        scheduler.setEffectiveSlots({ slots: initialSlots, reason });
      }
      const active: ActiveRun = {
        runId,
        config: null,
        paths,
        owner,
        journal,
        limits,
        scheduler,
        profiles: resolvedProfiles.entries,
        manifest,
        capacity,
        engineProcessIds: [],
        engineLaunchKeys: new Map(),
        sessionLeases: new Map(),
        heartbeat: null,
        deadlineTimer: null,
        graceTimer: null,
        pressureTimer: null,
        finishing: null,
        stopping: null,
        calibrating: false,
        developerOwnedApp: false,
        stackReady: null,
      };
      this.pool.setSlotLimit(initialSlots);
      await this.pool.useHeaded(validated.headed);
      this.active = active;
      void this.pool.prewarmDefault();
      this.startTimers({ active });
      if (initialSlots > 1) {
        this.restartPressureMonitor({ active, budgets: capacity.budgets });
      }

      // run.json first (placeholder binding is known up front). A PORT-env binding cannot be written
      // until a startup check has proven it, so that run.json follows the check. A public target is
      // already running elsewhere: nothing is probed or started, and the binding is external.
      const placeholder = usesPortPlaceholder({ command: request.startCommand });
      const background = request.backgroundStack === true && validated.targetMode !== "public" && (placeholder || request.readyPorts !== undefined);
      if (validated.targetMode === "public") {
        active.config = buildConfig({ kind: "external" });
        this.writeInitialRecord({ active, config: active.config });
      } else if (placeholder) {
        active.config = buildConfig({ kind: "placeholder" });
        this.writeInitialRecord({ active, config: active.config });
      } else if (background && request.readyPorts !== undefined) {
        active.config = buildConfig({ kind: "fixed", readyPorts: request.readyPorts });
        this.writeInitialRecord({ active, config: active.config });
      }
      const recordWritten = active.config !== null;

      const bringUp = async (): Promise<StackOutcome> => {
        if (validated.targetMode !== "public") {
          const startup = await this.prepareApp({ validated, request, journal: active.journal, paths, signal: limits.signal });
          if (!startup.ok) {
            return { ok: false, code: startup.code, reason: startup.reason };
          }
          active.developerOwnedApp = startup.developerOwnedApp;
          if (!recordWritten) {
            active.config = buildConfig(startup.portBinding);
            this.writeInitialRecord({ active, config: active.config });
          }
          const stack: RunStackOwnership = { startedByRun: !startup.developerOwnedApp, keepRunning: request.keepStackRunning === true };
          this.updateRecord({ paths, mutate: (current) => ({ ...current, stack }) });
        }
        const readyPortSet = new Set(request.readyPorts ?? []);
        const probeOrigins = validated.extraOrigins.filter((origin) => !readyPortSet.has(Number(new URL(origin).port)));
        const downOrigins = await probeExtraOrigins({ origins: probeOrigins });
        if (downOrigins.length > 0) {
          return { ok: false, code: "extra-origins-down", reason: `extraOrigins not reachable after the stack started: ${downOrigins.map((down) => `${down.origin} (${down.reason})`).join("; ")}` };
        }
        if (validated.targetMode === "local" && active.config !== null) {
          const repoConfig = readRepoConfig({ repoPath });
          const appUrl = active.config.appUrl;
          const apps = repoConfig.status === "ok" ? repoAppsOf({ config: repoConfig.config }).apps : [];
          const loginUrls = apps.flatMap((app) => (app.login === null ? [] : [new URL(app.login.path, app.isDefault ? appUrl : (app.appUrl ?? appUrl)).href]));
          const otherAppUrls = apps.flatMap((app) => (app.isDefault || app.appUrl === null ? [] : [app.appUrl]));
          await warmRoutes({ urls: [appUrl, ...otherAppUrls, ...loginUrls] });
        }
        return { ok: true };
      };

      if (background) {
        active.stackReady = bringUp()
          .catch((error: unknown): StackOutcome => ({ ok: false, code: "app-start-failed", reason: error instanceof Error ? error.message : String(error) }))
          .then(async (outcome) => {
            if (!outcome.ok && this.active === active) {
              await this.abortInit({ active, reason: outcome.reason });
            }
            return outcome;
          });
      } else {
        const outcome = await bringUp();
        if (!outcome.ok) {
          await this.abortInit({ active, reason: outcome.reason });
          return failure({ code: outcome.code, message: `${outcome.reason}\nrun folder: ${paths.runFolder}` });
        }
      }

      // Preparing state is updated after the health check.
      const preparingAt = this.now().toISOString();
      const record = this.updateRecord({ paths, mutate: (current) => ({ ...current, state: { phase: "preparing", enteredAt: preparingAt } }) });
      recordPhaseTransition({ paths, enter: "preparing", at: preparingAt });
      return success({ runFolder: paths.runFolder, record, diff: diffSummary });
    } catch (error) {
      const reason = `run init failed: ${error instanceof Error ? error.message : String(error)}`;
      if (this.active !== null && this.active.runId === runId) {
        await this.abortInit({ active: this.active, reason });
      } else {
        if (journal !== null) {
          await cleanupOwnedResources({ journal, control: this.control, worktrees: this.worktrees, now: this.now });
        }
        releaseLock({ repoPath, runId, owner });
      }
      return failure({ code: "run-init-failed", message: reason });
    }
  }

  private writeInitialRecord({ active, config }: { active: ActiveRun; config: RunConfig }): void {
    const stamp = this.now().toISOString();
    const record = RunRecordSchema.parse({
      config,
      state: { phase: "preparing", enteredAt: stamp },
      completedPhases: [],
      sourceDrift: null,
      updatedAt: stamp,
    });
    writeJsonAtomic({ path: active.paths.runJson, value: record });
  }

  /**
   * Health check, then start if nobody answers. An app that already answers is developer-owned: never
   * started, stopped or reconfigured. A PORT-env start command is proven by actually starting it.
   */
  private async prepareApp({ validated, request, journal, paths, signal }: StartupInputs): Promise<StartupResult> {
    if (request.readyPorts !== undefined) {
      return this.prepareFixedStack({ validated, request, journal, paths, signal, readyPorts: request.readyPorts });
    }
    const timeoutMs = validated.limits.startupTimeoutMs;
    const url = validated.appUrl.toString();
    const placeholder = usesPortPlaceholder({ command: request.startCommand });
    const envBinding: PortBinding = { kind: "env", variable: "PORT", startupCheckPassed: true };
    const binding: PortBinding = placeholder ? { kind: "placeholder" } : envBinding;

    const probe = await probeApp({ url });
    if (probe.answered) {
      if (placeholder) {
        return { ok: true, portBinding: binding, developerOwnedApp: true };
      }
      // PORT support must be proven without touching the developer's server: start on a spare port.
      const spare = await findFreePort();
      const spareUrl = new URL(url);
      spareUrl.port = String(spare);
      const proof = await this.startAndWait({ command: request.startCommand, port: spare, url: spareUrl.toString(), journal, paths, timeoutMs, signal, label: "port-check" });
      await this.stopStarted({ journal, processId: proof.processId, port: spare });
      return proof.ok
        ? { ok: true, portBinding: binding, developerOwnedApp: true }
        : { ok: false, code: "port-env-unproven", reason: `PORT support could not be proven on a spare port (${proof.reason}); use a {port} placeholder` };
    }

    const started = await this.startAndWait({
      command: placeholder ? substitutePort({ command: request.startCommand, port: validated.port }) : request.startCommand,
      port: validated.port,
      url,
      journal,
      paths,
      timeoutMs,
      signal,
      label: "app",
    });
    return started.ok
      ? { ok: true, portBinding: binding, developerOwnedApp: false }
      : { ok: false, code: "app-start-failed", reason: `the app did not answer at ${url}: ${started.reason}\nlast ${started.tailLines} lines of start output:\n${started.tail}` };
  }

  /**
   * Fixed-port stack: ready = the app URL answers and every ready port listens. Already up = developer-owned, never
   * touched; partly up = refused (no second stack). Otherwise the pre-start check, then the start command (180 s).
   */
  private async prepareFixedStack({ validated, request, journal, paths, signal, readyPorts }: FixedStackInputs): Promise<StartupResult> {
    const url = validated.appUrl.toString();
    const binding: PortBinding = { kind: "fixed", readyPorts };
    const probe = await probeApp({ url });
    const down = await downPorts({ ports: readyPorts });
    if (probe.answered && down.length === 0) {
      return { ok: true, portBinding: binding, developerOwnedApp: true };
    }
    if (probe.answered || down.length < readyPorts.length) {
      return { ok: false, code: "stack-partly-up", reason: `the stack is partly running (not listening: ${down.join(", ") || "none"}; app ${probe.answered ? "answers" : "does not answer"}); stop it or finish starting it, then retry` };
    }
    if (request.preStartCheck !== undefined) {
      const check = await runPreStartCheck({ command: request.preStartCheck, cwd: paths.repoPath, timeoutMs: PRE_START_CHECK_TIMEOUT_MS });
      if (!check.passed) {
        return { ok: false, code: "pre-start-check-failed", reason: `pre-start check \`${request.preStartCheck}\` failed: ${check.detail}` };
      }
    }
    const started = await this.startAndWait({
      command: request.startCommand,
      port: validated.port,
      url,
      journal,
      paths,
      timeoutMs: READY_PORTS_TIMEOUT_MS,
      signal,
      label: "app",
      readyPorts,
    });
    return started.ok
      ? { ok: true, portBinding: binding, developerOwnedApp: false }
      : { ok: false, code: "app-start-failed", reason: `the stack did not become ready (${url}, ports ${readyPorts.join(", ")}): ${started.reason}\nlast ${started.tailLines} lines of start output:\n${started.tail}` };
  }

  private async startAndWait({
    command,
    port,
    url,
    journal,
    paths,
    timeoutMs,
    signal,
    label,
    readyPorts,
  }: {
    command: string;
    port: number;
    url: string;
    journal: ResourceJournal;
    paths: RunPaths;
    timeoutMs: number;
    signal: AbortSignal;
    label: string;
    readyPorts?: readonly number[];
  }): Promise<{ ok: true; processId: string } | { ok: false; reason: string; tail: string; tailLines: number; processId: string }> {
    const processId = `${label}-${port}`;
    journal.reservePort({ port, processId: null });
    const started = startCommandProcess({ command, cwd: paths.repoPath, port, exportPort: readyPorts === undefined });
    if (!started.started) {
      journal.releasePort({ port });
      return { ok: false, reason: started.reason, tail: "", tailLines: 0, processId };
    }
    journal.addProcess({
      process: {
        id: processId,
        pid: started.process.identity.pid,
        processGroupId: started.process.identity.processGroupId,
        startedAt: started.process.identity.startedAt,
        kind: label === "app" ? "app" : "other",
        command: started.process.command,
      },
    });
    journal.attachPortProcess({ port, processId });
    const deadline = Date.now() + timeoutMs;
    const answered = await waitForApp({ url, timeoutMs, signal, started: started.process });
    const result = answered.answered && readyPorts !== undefined
      ? await waitForPorts({ ports: readyPorts, timeoutMs: Math.max(1, deadline - Date.now()), signal, started: started.process })
      : answered;
    if (result.answered) {
      return { ok: true, processId };
    }
    const tail = started.process.tail.text();
    return { ok: false, reason: result.detail, tail, tailLines: tail === "" ? 0 : tail.split("\n").length, processId };
  }

  private async stopStarted({ journal, processId, port }: { journal: ResourceJournal; processId: string; port: number }): Promise<void> {
    await stopJournaledProcess({ journal, processId, control: this.control });
    journal.releasePort({ port });
  }

  private async abortInit({ active, reason }: { active: ActiveRun; reason: string }): Promise<void> {
    if (existsSync(active.paths.runJson)) {
      const stamp = this.now().toISOString();
      this.updateRecord({
        paths: active.paths,
        mutate: (record) => (isTerminal({ record }) ? record : { ...record, state: { phase: "failed", endedAt: stamp, reason } }),
      });
    }
    await this.finishRun({ active });
  }

  /** `run ready`: waits for a stack `run init` started in the background; immediate otherwise. */
  async ready({ runId }: { runId: string }): Promise<Outcome<ResultFor<"run ready">>> {
    const active = this.active;
    if (active === null || active.runId !== runId) {
      return failure({ code: "run-not-available", message: `run ${runId} is not an active run of this runner` });
    }
    const waitStartedAt = Date.now();
    const outcome = active.stackReady === null ? { ok: true as const } : await active.stackReady;
    const waitedMs = Date.now() - waitStartedAt;
    if (waitedMs > 0 && !active.developerOwnedApp) {
      recordStackWait({ paths: active.paths, waitedMs });
    }
    return outcome.ok ? success({ ready: true as const }) : failure({ code: outcome.code, message: outcome.reason });
  }

  // -------------------------------------------------------------------------
  // run phase / stop / end / recover
  // -------------------------------------------------------------------------

  async phase({ runId, phase }: { runId: string; phase: ActiveRunPhase }): Promise<Outcome<ResultFor<"run phase">>> {
    const active = this.requireActive({ runId });
    if (isFailure(active)) {
      return active;
    }
    await this.enforceStop(active);
    const record = this.readRecord({ paths: active.paths });
    if (isTerminal({ record })) {
      return failure({
        code: "run-stopped",
        message: `run ${runId} already ended as ${record.state.phase}; build the partial report, then \`run end\``,
      });
    }
    const planned = plannedPhases({ mode: record.config.mode });
    const target = planned.indexOf(phase);
    if (target === -1) {
      return failure({ code: "phase-not-planned", message: `phase ${phase} is not part of a ${record.config.mode} run` });
    }
    const current = record.state.phase as ActiveRunPhase;
    if (target <= planned.indexOf(current)) {
      return failure({ code: "invalid-phase-transition", message: `cannot move from ${current} to ${phase}; phases only move forward` });
    }
    const completedPhases = record.completedPhases.includes(current) ? record.completedPhases : [...record.completedPhases, current];
    const enteredAt = this.now().toISOString();
    const next = this.updateRecord({
      paths: active.paths,
      mutate: (stored) => ({ ...stored, state: { phase, enteredAt }, completedPhases }),
    });
    recordPhaseTransition({ paths: active.paths, enter: phase, at: enteredAt });
    if (phase === "testing") {
      active.scheduler.armBaselineBarrier();
    } else if (current === "testing") {
      active.scheduler.completeBaseline();
    }
    return success({ record: next });
  }

  async stop({ runId, reason }: { runId: string; reason: string | undefined }): Promise<Outcome<ResultFor<"run stop">>> {
    const active = this.requireActive({ runId });
    if (isFailure(active)) {
      return active;
    }
    await this.stopWork({ active, kind: "stop", reason: reason ?? "stopped by `run stop`" });
    return success({ record: this.readRecord({ paths: active.paths }) });
  }

  async end({ runId, state, reason }: { runId: string; state: TerminalState; reason: string | undefined }): Promise<Outcome<ResultFor<"run end">>> {
    const active = this.active;
    if (active === null || active.runId !== runId) {
      const location = this.ended.get(runId);
      if (location === undefined) {
        return failure({ code: "run-not-found", message: `run ${runId} is not known to this runner; if its owner died use \`run recover\`` });
      }
      const record = this.readRecord({ paths: location.paths });
      return record.state.phase === state ? success({ record }) : failure({ code: "run-already-ended", message: `run ${runId} already ended as ${record.state.phase}` });
    }
    await this.enforceStop(active);
    const record = this.readRecord({ paths: active.paths });
    if (isTerminal({ record })) {
      if (state === "finished" && record.state.phase !== "finished") {
        return failure({ code: "run-stopped", message: `run ${runId} ended as ${record.state.phase}; it cannot finish` });
      }
    } else if (state === "finished") {
      const current = record.state.phase as ActiveRunPhase;
      const completed = record.completedPhases.includes(current) ? record.completedPhases : [...record.completedPhases, current];
      const missing = plannedPhases({ mode: record.config.mode }).filter((phase) => !completed.includes(phase));
      const noBugsToFix = missing.length > 0 && completed.includes("triage") && missing.every((phase) => NO_BUGS_SKIPPABLE_PHASES.includes(phase)) && triageConfirmedNone({ triageJson: active.paths.triageJson });
      if (missing.length > 0 && !noBugsToFix) {
        return failure({ code: "phases-incomplete", message: `cannot finish: no recorded evidence for ${missing.join(", ")}; end as failed or cancelled instead` });
      }
      const endedAt = this.now().toISOString();
      this.updateRecord({
        paths: active.paths,
        mutate: (stored) => ({ ...stored, completedPhases: completed, state: noBugsToFix ? { phase: "finished", endedAt, outcome: "no-bugs-to-fix" } : { phase: "finished", endedAt } }),
      });
    } else {
      const stamp = this.now().toISOString();
      this.updateRecord({
        paths: active.paths,
        mutate: (stored) => ({ ...stored, state: { phase: state, endedAt: stamp, reason: reason ?? `ended as ${state}` } }),
      });
    }
    recordPhaseTransition({ paths: active.paths, enter: null, at: this.now().toISOString() });
    this.releaseKeptStack({ active });
    const report = await this.finishRun({ active });
    const final = this.readRecord({ paths: active.paths });
    if (report.retained.length > 0) {
      return failure({
        code: "cleanup-incomplete",
        message: `run ended as ${final.state.phase} but ${report.retained.length} owned resource(s) remain journaled in ${active.paths.resourcesJson}: ${report.retained.map((entry) => `${entry.id} (${entry.reason})`).join("; ")}; run \`run recover\``,
      });
    }
    return success({ record: final });
  }

  private releaseKeptStack({ active }: { active: ActiveRun }): void {
    const stack = this.readRecord({ paths: active.paths }).stack;
    if (stack === undefined || !stack.startedByRun || !stack.keepRunning) {
      return;
    }
    const snapshot = active.journal.snapshot();
    for (const owned of snapshot.processes.filter((entry) => entry.kind === "app")) {
      active.journal.removeProcess({ id: owned.id });
      for (const reserved of snapshot.ports.filter((entry) => entry.processId === owned.id)) {
        active.journal.releasePort({ port: reserved.port });
      }
    }
  }

  async recover({ repoPath, runId }: { repoPath: string; runId: string | undefined }): Promise<Outcome<ResultFor<"run recover">>> {
    const resolved = await resolveRepo({ repoPath });
    const canonical = resolved.ok ? resolved.repoPath : repoPath;
    const outcome = await recoverRepo({ repoPath: canonical, runId, now: this.now, activeRunId: this.active?.runId ?? null, control: this.control, worktrees: this.worktrees });
    if (!outcome.ok) {
      return outcome;
    }
    const retained = outcome.runs.flatMap((run) => run.retained.map((entry) => `${run.runId}/${entry.id}: ${entry.reason}`));
    if (retained.length > 0) {
      return failure({ code: "recovery-incomplete", message: `could not clean: ${retained.join("; ")}; they stay journaled` });
    }
    return success({
      recovered: outcome.recovered,
      cleanedResources: outcome.runs.flatMap((run) => run.cleaned),
      retainedWorktrees: outcome.runs.flatMap((run) => run.retainedWorktrees),
    });
  }

  /** Daemon shutdown with a run still active: cancel it and clean what it owns. */
  async abandonActiveRun({ reason }: { reason: string }): Promise<void> {
    const active = this.active;
    if (active === null) {
      return;
    }
    await this.stopWork({ active, kind: "stop", reason });
    await this.finishRun({ active });
    await this.pool.shutdown();
  }

  // -------------------------------------------------------------------------
  // capacity calibrate
  // -------------------------------------------------------------------------

  async calibrate(request: RequestFor<"capacity calibrate">): Promise<Outcome<ResultFor<"capacity calibrate">>> {
    const active = this.requireActive({ runId: request.runId });
    if (isFailure(active)) {
      return active;
    }
    if (active.config === null) {
      return failure({ code: "run-not-available", message: "run setup has not finished" });
    }
    const config = active.config;
    const admission = this.admitWork({ runId: request.runId });
    if (!admission.ok) {
      return admission;
    }
    const record = this.readRecord({ paths: active.paths });
    if (record.state.phase !== "preparing" && record.state.phase !== "mapping") {
      return failure({ code: "calibration-phase", message: "capacity calibration runs before testing starts (preparing or mapping phase)" });
    }
    if (!config.fixture.declared || config.fixture.fixtureId !== request.fixtureId) {
      return failure({ code: "fixture-required", message: "capacity calibrate runs only on the run's declared disposable fixture (matching fixtureId)" });
    }
    if (this.sessions.count() > 0 || active.calibrating) {
      return failure({ code: "calibration-busy", message: "close all sessions first; calibration needs the machine to itself" });
    }
    const profiles = active.profiles.flatMap((entry) => (entry.assessment.status === "accepted" ? [entry.profile] : []));
    if (profiles.length === 0) {
      return failure({ code: "profile-unsupported", message: "no accepted profile can run on this fixture" });
    }
    const profileMix: ProfileRef[] = profiles.map((profile) => ({ id: profile.id, revision: profile.revision, resolvedHash: profile.resolvedHash }));
    const cacheKey = capacityCacheKey({
      headed: config.headed === true,
      requestedCeiling: request.requestedCeiling,
      fixtureId: request.fixtureId,
      workloadHash: calibrationWorkloadHash(),
      profileMix,
      budgets: request.budgets,
    });
    const cached = request.recalibrate === true ? null : findCachedCapacity({ repoPath: config.repoPath, key: cacheKey, now: this.now() });
    active.calibrating = true;
    try {
      const capacity =
        cached !== null
          ? reuseCapacityForRun({ cached, runId: config.runId, now: this.now() })
          : await active.scheduler.runExclusive(() =>
            runCalibration({
              runId: config.runId,
              repoPath: config.repoPath,
              fixture: config.fixture as Extract<FixtureDeclaration, { declared: true }>,
              startCommand: config.startCommand,
              requestedCeiling: request.requestedCeiling,
              requestedBrowserSlots: config.requestedBrowserSlots,
              budgets: request.budgets,
              profiles,
              pool: this.pool,
              sessions: this.sessions,
              journal: active.journal,
              signal: active.limits.signal,
              now: this.now,
            }),
          );
      if (cached === null) {
        storeCachedCapacity({ repoPath: config.repoPath, key: cacheKey, capacity });
      }
      writeCapacityFile({ path: active.paths.capacityJson, capacity });
      active.capacity = capacity;
      const slots = this.currentEffectiveSlots({ capacity, config });
      const source = capacity.reusedFrom === undefined ? "measured now" : `reused from run ${capacity.reusedFrom.runId}, measured ${capacity.reusedFrom.measuredAt}`;
      active.scheduler.setEffectiveSlots({ slots, reason: `capacity calibration validated ${capacity.validatedSlots} slot(s) (${source})` });
      this.pool.setSlotLimit(slots);
      this.restartPressureMonitor({ active, budgets: request.budgets });
      return success({ capacity });
    } catch (error) {
      this.pool.setSlotLimit(active.scheduler.stats().effectiveSlots);
      return failure({ code: "calibration-failed", message: error instanceof Error ? error.message : String(error) });
    } finally {
      active.calibrating = false;
    }
  }

  /** Admission limit from the stored capacity, re-fingerprinted against the machine as it is now. */
  private currentEffectiveSlots({ capacity, config }: { capacity: CapacityResult; config: RunConfig }): number {
    const machine = collectMachine({ engineVersion: capacity.machine.engineVersion, launchMode: capacity.machine.launchMode });
    const currentFingerprint = computeCapacityFingerprint({ machine, profileMix: capacity.profileMix, workloadHash: capacity.workload.hash });
    return effectiveSlotsFor({ capacity, currentFingerprint, requestedSlots: config.requestedBrowserSlots });
  }

  // -------------------------------------------------------------------------
  // session gate (used by `session open`)
  // -------------------------------------------------------------------------

  async prepareSession({
    runId,
    profile,
    executionKey,
  }: {
    runId: string;
    profile: BrowserProfile;
    executionKey: string | null;
  }): Promise<Outcome<PreparedSession>> {
    const admission = this.admitWork({ runId });
    if (!admission.ok) {
      return admission;
    }
    const active = this.active;
    if (active === null || active.config === null) {
      return failure({ code: "run-not-available", message: `run ${runId} is still preparing` });
    }
    const workClass: SlotWorkClass = executionKey === null ? "general" : profile.id === "desktop-baseline" ? "baseline" : "adverse";
    try {
      const lease = await active.scheduler.acquire({ workClass, signal: active.limits.signal, waitTimeoutMs: active.config.limits.startupTimeoutMs });
      return success({
        appUrl: active.config.appUrl,
        fixture: active.config.fixture,
        targetMode: active.config.targetMode,
        allowWrites: active.config.allowWrites,
        extraOrigins: active.config.extraOrigins,
        allowLocalWrites: active.config.allowLocalWrites,
        lease,
      });
    } catch (error) {
      if (error instanceof SchedulerError) {
        const stopped = error.code === "cancelled" || error.code === "closed";
        return failure({ code: stopped ? "run-stopping" : "no-browser-slot", message: error.message });
      }
      throw error;
    }
  }

  sessionOpened({ sessionId, lease }: { sessionId: string; lease: SlotLease }): void {
    if (this.active === null) {
      lease.release();
      return;
    }
    this.active.sessionLeases.set(sessionId, lease);
  }

  sessionFailed({ lease }: { lease: SlotLease }): void {
    lease.release();
  }

  sessionClosed({ sessionId }: { sessionId: string }): void {
    const lease = this.active?.sessionLeases.get(sessionId);
    if (lease !== undefined) {
      lease.release();
      this.active?.sessionLeases.delete(sessionId);
    }
  }

  // -------------------------------------------------------------------------
  // Internals: timers, stop, finish, record IO
  // -------------------------------------------------------------------------

  private requireActive({ runId }: { runId: string }): ActiveRun | Failure {
    const active = this.active;
    if (active === null || active.runId !== runId) {
      return failure({ code: "run-not-available", message: `run ${runId} is not the active run of this runner` });
    }
    return active;
  }

  private startTimers({ active }: { active: ActiveRun }): void {
    active.heartbeat = setInterval(() => {
      heartbeatLock({ repoPath: active.paths.repoPath, runId: active.runId, owner: active.owner, now: this.now() });
      active.journal.heartbeat();
    }, this.heartbeatIntervalMs);
    active.heartbeat.unref();
    active.deadlineTimer = setTimeout(() => {
      void this.enforceStop(active);
    }, active.limits.msUntilExecutionDeadline() + 5);
    active.deadlineTimer.unref();
  }

  /** Turns an expired deadline or a recorded stop into the terminal state and cancels work. */
  private async enforceStop(active: ActiveRun): Promise<void> {
    const stop = active.limits.currentStop();
    if (stop !== null) {
      await this.stopWork({ active, kind: stop.kind, reason: stop.reason });
    }
  }

  private stopWork({ active, kind, reason }: { active: ActiveRun; kind: "stop" | "deadline"; reason: string }): Promise<void> {
    active.stopping ??= (async () => {
      active.limits.requestStop({ kind, reason });
      active.scheduler.close({ reason });
      if (active.deadlineTimer !== null) {
        clearTimeout(active.deadlineTimer);
        active.deadlineTimer = null;
      }
      this.stopPressureMonitor({ active });
      await this.closeSessions({ active });
      if (existsSync(active.paths.runJson)) {
        const stamp = this.now().toISOString();
        const stopped = active.limits.currentStop();
        const cause = stopped ?? { kind, reason };
        this.updateRecord({
          paths: active.paths,
          mutate: (record) =>
            isTerminal({ record })
              ? record
              : { ...record, state: { phase: cause.kind === "stop" ? "cancelled" : "timed-out", endedAt: stamp, reason: cause.reason } },
        });
      }
      // The same cleanup path runs by itself if nobody ends the run within the grace.
      active.graceTimer = setTimeout(() => {
        void this.finishRun({ active });
      }, active.limits.limits.cleanupGraceMs);
      active.graceTimer.unref();
    })();
    return active.stopping;
  }

  private async closeSessions({ active }: { active: ActiveRun }): Promise<void> {
    await this.sessions.closeAll();
    for (const lease of active.sessionLeases.values()) {
      lease.release();
    }
    active.sessionLeases.clear();
  }

  /** Idempotent: stops owned resources, releases the lock, forgets the active run. */
  private finishRun({ active }: { active: ActiveRun }): Promise<CleanupReport> {
    active.finishing ??= (async () => {
      for (const timer of [active.deadlineTimer, active.graceTimer, active.pressureTimer]) {
        if (timer !== null) {
          clearTimeout(timer);
          clearInterval(timer);
        }
      }
      active.limits.requestStop({ kind: "stop", reason: "run ended" });
      active.scheduler.close({ reason: "run ended" });
      await this.closeSessions({ active });
      for (const id of active.engineProcessIds) {
        active.journal.removeProcess({ id });
      }
      active.engineProcessIds = [];
      active.engineLaunchKeys.clear();
      const report = await cleanupOwnedResources({ journal: active.journal, control: this.control, worktrees: this.worktrees, now: this.now });
      if (active.heartbeat !== null) {
        clearInterval(active.heartbeat);
      }
      releaseLock({ repoPath: active.paths.repoPath, runId: active.runId, owner: active.owner });
      this.ended.set(active.runId, { runId: active.runId, repoPath: active.paths.repoPath, paths: active.paths });
      if (this.active === active) {
        this.active = null;
      }
      this.pool.setSlotLimit(1);
      return report;
    })();
    return active.finishing;
  }

  private restartPressureMonitor({ active, budgets }: { active: ActiveRun; budgets: CapacityBudgets }): void {
    this.stopPressureMonitor({ active });
    if (active.scheduler.stats().effectiveSlots <= 1) {
      return;
    }
    let sampling = false;
    active.pressureTimer = setInterval(() => {
      if (sampling) {
        return;
      }
      sampling = true;
      const appRoots = active.journal.snapshot().processes.filter((entry) => entry.kind === "app" || entry.kind === "other").map((entry) => entry.pid);
      sampleProcessTree({ rootPid: process.pid, excludeSubtreeRoots: appRoots })
        .then((sample) => {
          if (sample.rssMiB > budgets.maxPeakRssSumMiB) {
            const before = active.scheduler.stats().effectiveSlots;
            const reduced = active.scheduler.reduceForPressure({
              validatedTiers: validatedTierSlots({ capacity: active.capacity }),
              reason: `Sentra-owned memory (browsers and runner children, app stack excluded) ${Math.round(sample.rssMiB)} MiB exceeds the ${budgets.maxPeakRssSumMiB} MiB budget; queued work is kept`,
            });
            this.pool.setSlotLimit(reduced);
            if (reduced < before) {
              process.stderr.write(`[sentra] browser slots reduced ${before} -> ${reduced}: Sentra-owned memory ${Math.round(sample.rssMiB)} MiB (browsers + runner children, your app stack excluded) exceeds the ${budgets.maxPeakRssSumMiB} MiB budget\n`);
            }
          }
        })
        .catch(() => undefined)
        .finally(() => {
          sampling = false;
        });
    }, PRESSURE_POLL_MS);
    active.pressureTimer.unref();
  }

  private stopPressureMonitor({ active }: { active: ActiveRun }): void {
    if (active.pressureTimer !== null) {
      clearInterval(active.pressureTimer);
      active.pressureTimer = null;
    }
  }

  private appendAdmissionEvent({ paths, event }: { paths: RunPaths; event: AdmissionEvent }): void {
    try {
      appendFileSync(paths.admissionEventsJsonl, `${JSON.stringify(event)}\n`, "utf8");
    } catch {
      // Evidence is best effort; a full disk must not turn a reduction into a crash.
    }
  }

  private readRecord({ paths }: { paths: RunPaths }): RunRecord {
    return RunRecordSchema.parse(readJsonFile({ path: paths.runJson }));
  }

  private updateRecord({ paths, mutate }: { paths: RunPaths; mutate: (record: RunRecord) => RunRecord }): RunRecord {
    const next = RunRecordSchema.parse({ ...mutate(this.readRecord({ paths })), updatedAt: this.now().toISOString() });
    writeJsonAtomic({ path: paths.runJson, value: next });
    return next;
  }
}

function isFailure(value: ActiveRun | Failure): value is Failure {
  return "ok" in value;
}
