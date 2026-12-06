import type { ReproTarget } from "@sentra/contracts";
import { readRepoConfig, repoAppsOf, roleOwnerOf, SINGLE_APP_KEY, targetAppOf } from "../run/repo-config";
import type { RepoApp, RepoApps } from "../run/repo-config";
import type { ActiveRunView } from "../run/run-manager";

export interface ResolveTargetAppParams {
  apps: RepoApps;
  /** The test's or step's `app`; undefined means the app owning `as`, else the default app. */
  app: string | undefined;
  as: string | undefined;
}

export type TargetAppResolution =
  | { ok: true; app: RepoApp }
  | { ok: false; code: "unknown-app" | "unknown-login-role"; reason: string };

/** The app an execution runs on and, with `as`, signs in to: the one rule execution, login and validation share. */
export function resolveTargetApp({ apps, app, as }: ResolveTargetAppParams): TargetAppResolution {
  const target = targetAppOf({ apps, app, as });
  if (target === null) {
    return { ok: false, code: "unknown-app", reason: `app ${app ?? ""} is not a key of apps in .sentra/config.json (${apps.apps.map((candidate) => candidate.key).join(", ")})` };
  }
  if (as === undefined) {
    return { ok: true, app: target };
  }
  if (!target.roles.includes(as)) {
    const owner = roleOwnerOf({ apps, role: as });
    return {
      ok: false,
      code: "unknown-login-role",
      reason: owner === undefined ? `${as} is not an account role in .sentra/config.json` : `${as} is an account of app ${owner.key}, not of app ${target.key}`,
    };
  }
  if (target.login === null) {
    return { ok: false, code: "unknown-login-role", reason: `${as}: .sentra/config.json has no login block${target.key === SINGLE_APP_KEY ? "" : ` for app ${target.key}`}` };
  }
  return { ok: true, app: target };
}

export interface AppBaseUrlParams {
  run: ActiveRunView;
  /** The execution's `app`; undefined is the run's default app. */
  app: string | undefined;
  targetInstance: ReproTarget;
  /** Where the default app is served for this target. */
  baseUrl: string;
}

export type AppBaseUrl = { ok: true; baseUrl: string; canonicalBaseUrl: string } | { ok: false; reason: string };

/** Base and canonical URL of an execution's target app. A non-default app runs only on the developer's stack. */
export function appBaseUrlFor({ run, app, targetInstance, baseUrl }: AppBaseUrlParams): AppBaseUrl {
  if (app === undefined) {
    return { ok: true, baseUrl, canonicalBaseUrl: run.config.appUrl };
  }
  const read = readRepoConfig({ repoPath: run.config.repoPath });
  const target = read.status === "ok" ? resolveTargetApp({ apps: repoAppsOf({ config: read.config }), app, as: undefined }) : null;
  if (target === null || !target.ok || target.app.appUrl === null) {
    return { ok: false, reason: `app ${app} is not in .sentra/config.json apps` };
  }
  if (targetInstance !== "dev") {
    return { ok: false, reason: `app ${app} runs only on the developer's stack; ${targetInstance} instances serve the default app only` };
  }
  return { ok: true, baseUrl: target.app.appUrl, canonicalBaseUrl: target.app.appUrl };
}
