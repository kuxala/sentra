import type {
  BrowserProfile,
  BuiltInProfileId,
  Engine,
  FixtureDeclaration,
  ProfileRef,
  RunLimits,
  RunnerCommand,
  RunnerRequest,
  TargetMode,
} from "@sentra/contracts";
import { allowsTargetHost, expandExtraOrigins } from "@sentra/contracts";
import { browserNotInstalledMessage, findMissingChromium } from "../browser/local-browser";
import type { FindMissingChromiumParams } from "../browser/local-browser";
import { assessProfile, getBuiltInProfile, listBuiltInProfiles, SUPPORTED_ENGINES } from "../browser/profiles";
import type { ProfileAssessment } from "../browser/profiles";
import { execFileSync } from "node:child_process";
import { availableParallelism, freemem, totalmem } from "node:os";
import { DEFAULT_SLOT_CEILING, VALIDATED_SLOT_CEILING, uncalibratedLocalSlots } from "./capacity";
import { resolveRunLimits } from "./limits";
import type { Failure } from "./outcome";
import { failure } from "./outcome";
import { isSafeRunName } from "./run-folder";

/** The PRD wording a second `/sentra` in the same repository gets. */
export const REPO_RUN_IN_PROGRESS_MESSAGE = "A run is already in progress in this repo";

export type RunInitRequest = Extract<RunnerRequest, { command: Extract<RunnerCommand, "run init"> }>;

/** A `run init` request after validation, with defaults applied. */
export interface ValidatedInit {
  name: string;
  appUrl: URL;
  targetMode: TargetMode;
  allowWrites: boolean;
  extraOrigins: string[];
  allowLocalWrites: boolean;
  /** Explicit port of the app URL; the start command receives it. 0 for a public target, which starts no app. */
  port: number;
  engines: Engine[];
  requestedBrowserSlots: number;
  fixture: FixtureDeclaration;
  limits: RunLimits;
  declaresPortEnv: boolean;
  headed: boolean;
}

export type ValidateInitResult = { ok: true; value: ValidatedInit } | Failure;

export interface ValidateInitParams {
  request: RunInitRequest;
  /** Highest validated tier cached for this machine, or null. Used only when the request names no slot count. */
  cachedTier?: number | null;
  /** Test seam for the browser-installed check; defaults to the real machine. */
  findMissingBrowser?: (params: FindMissingChromiumParams) => string | null;
}

/** Everything checkable without touching the repository or the app. Order follows the PRD: host first. */
function underMemoryPressure(): boolean {
  if (process.platform === "darwin") {
    try {
      return Number(execFileSync("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], { encoding: "utf8", timeout: 500 }).trim()) > 1;
    } catch {
      return true;
    }
  }
  return freemem() / totalmem() < 0.2;
}

export function validateInitRequest({ request, cachedTier = null, findMissingBrowser = findMissingChromium }: ValidateInitParams): ValidateInitResult {
  const appUrl = new URL(request.appUrl);
  const targetMode = request.targetMode ?? "local";
  if (!allowsTargetHost({ hostname: appUrl.hostname, targetMode })) {
    return failure({ code: "host-not-local", message: "Sentra only tests local apps" });
  }
  if (appUrl.protocol !== "http:" && appUrl.protocol !== "https:") {
    return failure({ code: "invalid-request", message: `app URL must be http or https, got ${appUrl.protocol}` });
  }
  if (targetMode === "public") {
    if (request.mode !== "report-only") {
      return failure({ code: "invalid-request", message: "public targets start no app and run no fixes: mode must be report-only" });
    }
    if ((request.requestedBrowserSlots ?? 1) > 2) {
      return failure({ code: "invalid-request", message: "a public target runs at most two browser slots; raise it only for a local run" });
    }
    if (request.startCommand !== "") {
      return failure({ code: "invalid-request", message: "a public target is already running: startCommand must be empty" });
    }
  } else {
    if (appUrl.port === "") {
      return failure({ code: "invalid-request", message: "app URL needs an explicit port; the start command receives it" });
    }
    if (request.startCommand.trim() === "") {
      return failure({ code: "invalid-request", message: "a local target needs a start command" });
    }
  }
  const extraOrigins = expandExtraOrigins(request.extraOrigins ?? []);
  if (!extraOrigins.ok) {
    return failure({ code: "invalid-request", message: extraOrigins.message });
  }
  if (targetMode === "public" && (extraOrigins.origins.length > 0 || request.allowLocalWrites === true)) {
    return failure({ code: "invalid-request", message: "extraOrigins and allowLocalWrites apply to local targets only" });
  }
  if (!isSafeRunName(request.name)) {
    return failure({
      code: "invalid-request",
      message: "run name becomes a folder name: use letters, digits, '.', '_' or '-' (max 64, starting with a letter or digit)",
    });
  }
  const engines = request.engines ?? ["chromium"];
  const unsupported = engines.filter((engine) => !SUPPORTED_ENGINES.includes(engine));
  if (unsupported.length > 0) {
    return failure({
      code: "engine-unsupported",
      message: `engine ${unsupported.join(", ")} is not available in this runner (Chromium only until P13); not substituted`,
    });
  }
  const missingBrowser = findMissingBrowser({ headed: request.headed === true });
  if (missingBrowser !== null) {
    return failure({ code: "browser-not-installed", message: browserNotInstalledMessage({ missingPath: missingBrowser }) });
  }
  let limits: RunLimits;
  try {
    limits = resolveRunLimits({ overrides: request.limits });
  } catch (error) {
    return failure({ code: "invalid-request", message: `limits can only be lowered: ${error instanceof Error ? error.message : String(error)}` });
  }
  return {
    ok: true,
    value: {
      name: request.name,
      appUrl,
      targetMode,
      allowWrites: request.allowWrites === true,
      extraOrigins: extraOrigins.origins.filter((origin) => origin !== appUrl.origin),
      allowLocalWrites: request.allowLocalWrites === true,
      port: appUrl.port === "" ? 0 : Number(appUrl.port),
      engines,
      requestedBrowserSlots: request.requestedBrowserSlots ?? (targetMode !== "local" ? 1 : cachedTier !== null ? Math.min(cachedTier, underMemoryPressure() ? DEFAULT_SLOT_CEILING : VALIDATED_SLOT_CEILING) : uncalibratedLocalSlots({ cpuCount: availableParallelism() })),
      fixture: request.fixture ?? { declared: false },
      limits,
      declaresPortEnv: request.declaresPortEnv === true,
      headed: request.headed === true,
    },
  };
}

/** `profiles.json`: the frozen profiles and whether each can run in this run. Rejected is Blocked, never substituted. */
export interface ProfileEntry {
  profile: BrowserProfile;
  assessment: ProfileAssessment;
}

export interface ProfilesDocument {
  runId: string;
  resolvedAt: string;
  engines: Engine[];
  fixture: FixtureDeclaration;
  profiles: ProfileEntry[];
}

export interface ResolvedProfiles {
  refs: ProfileRef[];
  entries: ProfileEntry[];
}

export interface ResolveRunProfilesParams {
  fixture: FixtureDeclaration;
  targetMode: TargetMode;
  /** Built-in profiles beyond the defaults (compat profiles); ids already in the default list are ignored. */
  extraProfiles?: readonly BuiltInProfileId[];
}

/** The five built-in profiles plus requested compat profiles, frozen, each assessed against the run's fixture declaration. */
export function resolveRunProfiles({ fixture, targetMode, extraProfiles = [] }: ResolveRunProfilesParams): ResolvedProfiles {
  const defaults = listBuiltInProfiles();
  const known = new Set(defaults.map((profile) => profile.id));
  const extras = [...new Set(extraProfiles)].flatMap((id) => {
    const profile = known.has(id) ? undefined : getBuiltInProfile(id);
    return profile === undefined ? [] : [profile];
  });
  const entries = [...defaults, ...extras].map((profile): ProfileEntry => ({ profile, assessment: assessProfile({ profile, fixture, targetMode }) }));
  return {
    refs: entries.map(({ profile }) => ({ id: profile.id, revision: profile.revision, resolvedHash: profile.resolvedHash })),
    entries,
  };
}

/** `{port}` anywhere in the command becomes the app port; PORT is always exported as well. */
export function usesPortPlaceholder({ command }: { command: string }): boolean {
  return command.includes("{port}");
}
