import type {
  BrowserProfile,
  Engine,
  FixtureDeclaration,
  ProfileRef,
  RunLimits,
  RunnerCommand,
  RunnerRequest,
} from "@sentra/contracts";
import { isLocalOrPrivateHost } from "../browser/network-policy";
import { assessProfile, listBuiltInProfiles, SUPPORTED_ENGINES } from "../browser/profiles";
import type { ProfileAssessment } from "../browser/profiles";
import { isSafeStartCommand } from "./app-health";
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
  /** Explicit port of the app URL; the start command receives it. */
  port: number;
  engines: Engine[];
  requestedBrowserSlots: number;
  fixture: FixtureDeclaration;
  limits: RunLimits;
  declaresPortEnv: boolean;
}

export type ValidateInitResult = { ok: true; value: ValidatedInit } | Failure;

/** Everything checkable without touching the repository or the app. Order follows the PRD: host first. */
export function validateInitRequest({ request }: { request: RunInitRequest }): ValidateInitResult {
  const appUrl = new URL(request.appUrl);
  if (!isLocalOrPrivateHost(appUrl.hostname)) {
    return failure({ code: "host-not-local", message: "Sentra only tests local apps" });
  }
  if (appUrl.protocol !== "http:" && appUrl.protocol !== "https:") {
    return failure({ code: "invalid-request", message: `app URL must be http or https, got ${appUrl.protocol}` });
  }
  if (appUrl.port === "") {
    return failure({ code: "invalid-request", message: "app URL needs an explicit port; the start command receives it" });
  }
  if (!isSafeStartCommand({ command: request.startCommand })) {
    return failure({
      code: "invalid-request",
      message: "start command must not contain shell metacharacters (; & | < > ` $ ( ) or newlines); pass a plain command and arguments",
    });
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
      port: Number(appUrl.port),
      engines,
      requestedBrowserSlots: request.requestedBrowserSlots ?? 1,
      fixture: request.fixture ?? { declared: false },
      limits,
      declaresPortEnv: request.declaresPortEnv === true,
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

/** The five built-in profiles, frozen, each assessed against the run's fixture declaration. */
export function resolveRunProfiles({ fixture }: { fixture: FixtureDeclaration }): ResolvedProfiles {
  const entries = listBuiltInProfiles().map((profile): ProfileEntry => ({ profile, assessment: assessProfile({ profile, fixture }) }));
  return {
    refs: entries.map(({ profile }) => ({ id: profile.id, revision: profile.revision, resolvedHash: profile.resolvedHash })),
    entries,
  };
}

/** `{port}` anywhere in the command becomes the app port; PORT is always exported as well. */
export function usesPortPlaceholder({ command }: { command: string }): boolean {
  return command.includes("{port}");
}
