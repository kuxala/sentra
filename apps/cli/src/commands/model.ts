import {
  LOCAL_VISION_MANIFEST,
  artifactExecutablePath,
  downloadArtifact,
  readCacheStatus,
  removeCache,
  resolveArtifactPlatform,
  resolveCacheDirectory,
  selectArtifacts,
} from "@sentra/local-vision";
import type {
  ArtifactInstallResult,
  CacheEnvironment,
  CacheRemoval,
  CacheStatus,
  DownloadArtifactParams,
  LocalVisionArtifact,
  LocalVisionManifest,
  LocalVisionPlatform,
} from "@sentra/local-vision";

/**
 * `sentra model install|status|remove`: the vision model in the user's cache folder.
 *
 * Install selects the artifacts this machine needs (its llama-server build plus the shared model and
 * projector), prints the total size before the first byte, and shows one progress bar on a terminal or
 * percentage lines elsewhere. Expected failures — unsupported platform, no network, a checksum
 * mismatch — are one line each with a non-zero exit, never a stack trace.
 *
 * Everything that touches the network, the disk or the terminal is injectable, so the command tests
 * never download anything. `installModel` and `readModelStatus` are also the helpers the run wiring
 * uses to ensure the model and to report its state.
 */

const INTERRUPT_MESSAGE = "Interrupted. Run `npx sentra-qa model install` again to resume the download.";
const PROGRESS_WIDTH = 28;
const NON_TTY_STEP_PERCENT = 10;

export type ModelCommand = { kind: "install" } | { kind: "status" } | { kind: "remove" };

export type DownloadFunction = (params: DownloadArtifactParams) => Promise<ArtifactInstallResult>;

export interface ModelCommandDeps {
  /** Pinned manifest; tests pass a small one with real byte sizes. */
  manifest?: LocalVisionManifest;
  environment?: Partial<CacheEnvironment>;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Injected by tests so install never reaches the network. */
  download?: DownloadFunction;
  /** True only when stdout is a terminal: a bar there, percentage lines otherwise. */
  isTerminal?: boolean;
  /** Raw stdout write, no newline added (the bar redraws its line). */
  stdout?: (text: string) => void;
  /** One stderr line per expected failure. */
  stderr?: (line: string) => void;
}

export interface ModelPlan {
  platform: LocalVisionPlatform;
  rootDir: string;
  /** This machine's server build plus the shared model and projector. */
  artifacts: LocalVisionArtifact[];
  totalBytes: number;
}

export type ModelPlanResult = { kind: "ok"; plan: ModelPlan } | { kind: "unsupported"; message: string };

export interface ResolveModelPlanParams {
  deps?: ModelCommandDeps;
}

export type ModelStatusResult =
  | { kind: "supported"; platform: LocalVisionPlatform; plan: ModelPlan; cache: CacheStatus }
  | { kind: "unsupported"; message: string };

export interface ReadModelStatusParams {
  deps?: ModelCommandDeps;
}

export type InstallModelResult =
  | {
      kind: "installed";
      plan: ModelPlan;
      /** Artifacts fetched by this call. */
      installedNow: number;
      /** Artifacts already complete on disk. */
      alreadyInstalled: number;
      executablePath: string | null;
    }
  | { kind: "unsupported"; message: string }
  | { kind: "failed"; message: string; hint: string | null };

export interface InstallModelParams {
  deps?: ModelCommandDeps;
}

export interface RemoveModelParams {
  deps?: ModelCommandDeps;
}

export interface RunModelCommandParams {
  command: ModelCommand;
  deps?: ModelCommandDeps;
}

export interface ModelProgress {
  update: (receivedBytes: number) => void;
  finish: () => void;
  /** Ends the line after a failure, without claiming 100%. */
  stop: () => void;
}

export interface CreateModelProgressParams {
  totalBytes: number;
  isTerminal: boolean;
  stdout: (text: string) => void;
}

interface ResolvedDeps {
  manifest: LocalVisionManifest;
  environment: Partial<CacheEnvironment>;
  platform: NodeJS.Platform;
  arch: string;
  download: DownloadFunction;
  isTerminal: boolean;
  stdout: (text: string) => void;
  stderr: (line: string) => void;
}

function resolveDeps({ deps = {} }: { deps?: ModelCommandDeps }): ResolvedDeps {
  return {
    manifest: deps.manifest ?? LOCAL_VISION_MANIFEST,
    environment: deps.environment ?? {},
    platform: deps.platform ?? process.platform,
    arch: deps.arch ?? process.arch,
    download: deps.download ?? downloadArtifact,
    isTerminal: deps.isTerminal ?? process.stdout.isTTY === true,
    stdout: deps.stdout ?? ((text) => process.stdout.write(text)),
    stderr: deps.stderr ?? ((line) => console.error(line)),
  };
}

function formatBytes({ bytes }: { bytes: number }): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${bytes} B`;
}

function unsupportedMessage({ platform, arch }: { platform: NodeJS.Platform; arch: string }): string {
  return `the vision model has no build for this machine (${platform}-${arch})`;
}

function percentOf({ received, total }: { received: number; total: number }): number {
  if (total <= 0) {
    return 100;
  }
  const percent = Math.floor((received / total) * 100);
  return percent < 0 ? 0 : percent > 100 ? 100 : percent;
}

function barLine({ received, total }: { received: number; total: number }): string {
  const percent = percentOf({ received, total });
  const filled = Math.round((percent / 100) * PROGRESS_WIDTH);
  const bar = `${"#".repeat(filled)}${"-".repeat(PROGRESS_WIDTH - filled)}`;
  return `[${bar}] ${String(percent).padStart(3, " ")}%  ${formatBytes({ bytes: received })} of ${formatBytes({ bytes: total })}`;
}

/**
 * Terminal: one bar line redrawn in place. Anything else: a line per 10% step, so a CI log stays
 * readable and the run does not print thousands of lines.
 */
export function createModelProgress({ totalBytes, isTerminal, stdout }: CreateModelProgressParams): ModelProgress {
  let lastPercent = 0;
  let lastStep = 0;
  let finished = false;

  const finish = (): void => {
    if (finished) {
      return;
    }
    finished = true;
    if (isTerminal) {
      stdout(`\r${barLine({ received: totalBytes, total: totalBytes })}\n`);
      return;
    }
    if (lastStep < 100) {
      stdout(`Vision model: 100%\n`);
      lastStep = 100;
    }
  };

  const stop = (): void => {
    if (finished) {
      return;
    }
    finished = true;
    if (isTerminal) {
      stdout("\n");
    }
  };

  const update = (receivedBytes: number): void => {
    if (finished) {
      return;
    }
    if (isTerminal) {
      const percent = percentOf({ received: receivedBytes, total: totalBytes });
      if (percent === lastPercent) {
        return;
      }
      lastPercent = percent;
      stdout(`\r${barLine({ received: receivedBytes, total: totalBytes })}`);
      return;
    }
    const percent = percentOf({ received: receivedBytes, total: totalBytes });
    const step = Math.floor(percent / NON_TTY_STEP_PERCENT) * NON_TTY_STEP_PERCENT;
    if (step <= lastStep) {
      return;
    }
    lastStep = step;
    stdout(`Vision model: ${step}%\n`);
  };

  return { update, finish, stop };
}

/** The artifacts for this machine and where they go; null platform means unsupported. */
export function resolveModelPlan({ deps }: ResolveModelPlanParams = {}): ModelPlanResult {
  const resolved = resolveDeps({ deps });
  const platform = resolveArtifactPlatform({ platform: resolved.platform, arch: resolved.arch });
  if (platform === null) {
    return { kind: "unsupported", message: unsupportedMessage({ platform: resolved.platform, arch: resolved.arch }) };
  }
  const artifacts = selectArtifacts({ artifacts: resolved.manifest.artifacts, platform });
  if (artifacts.length === 0) {
    return { kind: "unsupported", message: unsupportedMessage({ platform: resolved.platform, arch: resolved.arch }) };
  }
  const directory = resolveCacheDirectory({ environment: resolved.environment });
  return {
    kind: "ok",
    plan: {
      platform,
      rootDir: directory.rootDir,
      artifacts,
      totalBytes: artifacts.reduce((total, artifact) => total + artifact.sizeBytes, 0),
    },
  };
}

export async function readModelStatus({ deps }: ReadModelStatusParams = {}): Promise<ModelStatusResult> {
  const resolved = resolveDeps({ deps });
  const planned = resolveModelPlan({ deps });
  if (planned.kind === "unsupported") {
    return planned;
  }
  const directory = resolveCacheDirectory({ environment: resolved.environment });
  const cache = await readCacheStatus({ directory, artifacts: planned.plan.artifacts });
  return { kind: "supported", platform: planned.plan.platform, plan: planned.plan, cache };
}

/**
 * Installs every artifact this machine needs, one at a time, printing the total size first and the
 * progress as it goes. A failure stops at the first artifact; the bytes already kept stay resumable.
 */
export async function installModel({ deps }: InstallModelParams = {}): Promise<InstallModelResult> {
  const resolved = resolveDeps({ deps });
  const planned = resolveModelPlan({ deps });
  if (planned.kind === "unsupported") {
    return planned;
  }
  const { plan } = planned;
  const directory = resolveCacheDirectory({ environment: resolved.environment });
  const before = await readCacheStatus({ directory, artifacts: plan.artifacts });
  if (before.state === "installed") {
    resolved.stdout(`Vision model already installed (${formatBytes({ bytes: before.bytesUsed })})\n`);
    return {
      kind: "installed",
      plan,
      installedNow: 0,
      alreadyInstalled: plan.artifacts.length,
      executablePath: executableFor({ plan }),
    };
  }

  resolved.stdout(
    `Downloading the vision model (${formatBytes({ bytes: plan.totalBytes })}) into ${plan.rootDir}\n`,
  );

  const progress = createModelProgress({
    totalBytes: plan.totalBytes,
    isTerminal: resolved.isTerminal,
    stdout: resolved.stdout,
  });

  let completedBytes = 0;
  let installedNow = 0;
  let alreadyInstalled = 0;
  for (const artifact of plan.artifacts) {
    const offset = completedBytes;
    const result = await resolved.download({
      artifact,
      rootDir: plan.rootDir,
      onProgress: (progressEvent) => progress.update(offset + progressEvent.receivedBytes),
    });
    if (result.kind === "failed") {
      progress.stop();
      return result.code === "unsupported_platform"
        ? { kind: "unsupported", message: result.reason }
        : { kind: "failed", message: result.reason, hint: result.hint };
    }
    completedBytes += artifact.sizeBytes;
    progress.update(completedBytes);
    if (result.receivedBytes === 0) {
      alreadyInstalled += 1;
    } else {
      installedNow += 1;
    }
    if (result.quarantineNotice !== null) {
      resolved.stdout(`${result.quarantineNotice}\n`);
    }
  }
  progress.finish();

  return { kind: "installed", plan, installedNow, alreadyInstalled, executablePath: executableFor({ plan }) };
}

function executableFor({ plan }: { plan: ModelPlan }): string | null {
  const server = plan.artifacts.find((artifact) => artifact.kind === "server");
  return server === undefined ? null : artifactExecutablePath({ rootDir: plan.rootDir, artifact: server });
}

/** Deletes the whole cache folder. Missing is success, so `model remove` is safe to repeat. */
export async function removeModel({ deps }: RemoveModelParams = {}): Promise<CacheRemoval> {
  const resolved = resolveDeps({ deps });
  const directory = resolveCacheDirectory({ environment: resolved.environment });
  return removeCache({ directory });
}

function printStatus({ result, deps }: { result: ModelStatusResult; deps: ResolvedDeps }): number {
  if (result.kind === "unsupported") {
    deps.stderr(result.message);
    return 1;
  }
  const { cache, plan } = result;
  if (cache.state === "installed") {
    deps.stdout(`Vision model: installed\n`);
    deps.stdout(`Machine: ${plan.platform}\n`);
    deps.stdout(`Path: ${cache.rootDir} (${formatBytes({ bytes: cache.bytesUsed })})\n`);
    return 0;
  }
  const label = cache.state === "partial" ? "partially installed (interrupted)" : "not installed";
  deps.stdout(`Vision model: ${label}\n`);
  deps.stdout(`Machine: ${plan.platform}\n`);
  deps.stdout(`Path: ${cache.rootDir}${cache.bytesUsed > 0 ? ` (${formatBytes({ bytes: cache.bytesUsed })} kept)` : ""}\n`);
  deps.stdout(`Install: npx sentra-qa model install (${formatBytes({ bytes: plan.totalBytes })})\n`);
  return 0;
}

function printInstalled({ result, deps }: { result: InstallModelResult; deps: ResolvedDeps }): number {
  switch (result.kind) {
    case "unsupported":
      deps.stderr(result.message);
      return 2;
    case "failed":
      deps.stderr(result.message);
      if (result.hint !== null) {
        deps.stderr(`hint: ${result.hint}`);
      }
      return 2;
    case "installed": {
      if (result.installedNow > 0) {
        deps.stdout(
          `Vision model ready in ${result.plan.rootDir} (${formatBytes({ bytes: result.plan.totalBytes })})\n`,
        );
      }
      return 0;
    }
  }
}

function printRemoval({ removal, deps }: { removal: CacheRemoval; deps: ResolvedDeps }): number {
  if (removal.kind === "removed") {
    deps.stdout(`Removed the vision model from ${removal.rootDir} (${formatBytes({ bytes: removal.bytesFreed })} freed)\n`);
    return 0;
  }
  deps.stdout(`No vision model to remove (${removal.rootDir})\n`);
  return 0;
}

/** Ctrl-C keeps the partial download: the next `model install` resumes it. */
async function installWithInterruptGuard({ deps }: { deps: ResolvedDeps }): Promise<number> {
  const onInterrupt = (): void => {
    deps.stdout(`\n${INTERRUPT_MESSAGE}\n`);
    process.exit(130);
  };
  process.once("SIGINT", onInterrupt);
  try {
    return printInstalled({ result: await installModel({ deps }), deps });
  } finally {
    process.removeListener("SIGINT", onInterrupt);
  }
}

/** Dispatch for `sentra model …`; the exit code is the command's. */
export async function runModelCommand({ command, deps }: RunModelCommandParams): Promise<number> {
  const resolved = resolveDeps({ deps });
  switch (command.kind) {
    case "install":
      return installWithInterruptGuard({ deps: resolved });
    case "status":
      return printStatus({ result: await readModelStatus({ deps: resolved }), deps: resolved });
    case "remove":
      return printRemoval({ removal: await removeModel({ deps: resolved }), deps: resolved });
  }
}
