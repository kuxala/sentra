import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SentraRepoConfigSchema } from "@sentra/contracts";
import type { SentraAccount, SentraLogin, SentraRepoConfig } from "@sentra/contracts";

const CONFIG_RELATIVE_PATH = join(".sentra", "config.json");
export const SINGLE_APP_KEY = "app";
const ACCOUNT_PLACEHOLDER = /\{\{account:([a-z][a-z0-9-]*):(email|password)\}\}/g;

export interface RepoConfigParams {
  repoPath: string;
}

export type RepoConfigRead =
  | { status: "missing" }
  | { status: "invalid"; message: string }
  | { status: "ok"; config: SentraRepoConfig };

export function repoConfigPath({ repoPath }: RepoConfigParams): string {
  return join(repoPath, CONFIG_RELATIVE_PATH);
}

/** `<repo>/.sentra/config.json`, parsed. A missing file is not an error. */
export function readRepoConfig({ repoPath }: RepoConfigParams): RepoConfigRead {
  const path = repoConfigPath({ repoPath });
  if (!existsSync(path)) {
    return { status: "missing" };
  }
  try {
    const parsed = SentraRepoConfigSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { status: "invalid", message: `${path}: ${issue?.path.join(".") ?? ""} ${issue?.message ?? "invalid"}`.trim() };
    }
    return { status: "ok", config: parsed.data };
  } catch (error) {
    return { status: "invalid", message: `${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** One target app: an `apps.<key>` entry, or the single-app keys as app `app` with the whole repo as its source root. */
export interface RepoApp {
  key: string;
  appUrl: string | null;
  sourceRoots: string[];
  accounts: Record<string, SentraAccount>;
  /** The app's `as` roles: the keys of its `accounts`. */
  roles: string[];
  login: SentraLogin | null;
  routeSources: string[];
  notes: string | null;
  isDefault: boolean;
}

export interface RepoApps {
  defaultApp: string;
  apps: RepoApp[];
  multi: boolean;
}

export interface RepoConfigOnly {
  config: SentraRepoConfig;
}

export function repoAppsOf({ config }: RepoConfigOnly): RepoApps {
  if (config.apps === undefined) {
    return {
      defaultApp: SINGLE_APP_KEY,
      multi: false,
      apps: [{ key: SINGLE_APP_KEY, appUrl: config.appUrl ?? null, sourceRoots: ["."], accounts: config.accounts ?? {}, roles: Object.keys(config.accounts ?? {}), login: config.login ?? null, routeSources: [], notes: config.notes ?? null, isDefault: true }],
    };
  }
  const defaultApp = config.defaultApp ?? Object.keys(config.apps)[0] ?? SINGLE_APP_KEY;
  return {
    defaultApp,
    multi: true,
    apps: Object.entries(config.apps).map(([key, app]) => ({
      key,
      appUrl: app.appUrl,
      sourceRoots: app.sourceRoots,
      accounts: app.accounts ?? {},
      roles: Object.keys(app.accounts ?? {}),
      login: app.login ?? null,
      routeSources: app.routeSources ?? [],
      notes: app.notes ?? null,
      isDefault: key === defaultApp,
    })),
  };
}

export interface TargetAppParams {
  apps: RepoApps;
  app?: string | undefined;
  as?: string | undefined;
}

/** `app` when given, else the app owning role `as`, else the default app; null when `app` names no app. */
export function targetAppOf({ apps, app, as }: TargetAppParams): RepoApp | null {
  if (app !== undefined) {
    return apps.apps.find((candidate) => candidate.key === app) ?? null;
  }
  const owner = as === undefined ? undefined : roleOwnerOf({ apps, role: as });
  return owner ?? apps.apps.find((candidate) => candidate.isDefault) ?? null;
}

export interface RoleOwnerParams {
  apps: RepoApps;
  role: string;
}

/** The app whose `accounts` hold the role; role names are unique across apps. */
export function roleOwnerOf({ apps, role }: RoleOwnerParams): RepoApp | undefined {
  return apps.apps.find((candidate) => candidate.roles.includes(role));
}

function allAccountsOf({ config }: RepoConfigOnly): Record<string, SentraAccount> {
  return Object.assign({}, ...repoAppsOf({ config }).apps.map((app) => app.accounts)) as Record<string, SentraAccount>;
}

/** The `run init` fields the config supplies. `accounts` and `notes` never enter a request. */
export function runInitDefaults({ config }: { config: SentraRepoConfig }): Record<string, unknown> {
  const apps = repoAppsOf({ config });
  const defaults: Record<string, unknown> = {
    appUrl: config.appUrl ?? apps.apps.find((app) => app.isDefault)?.appUrl ?? undefined,
    startCommand: config.startCommand,
    readyPorts: config.readyPorts,
    preStartCheck: config.preStartCheck,
    extraOrigins: config.extraOrigins,
    allowLocalWrites: config.allowLocalWrites,
    keepStackRunning: config.keepStackRunning,
    requestedBrowserSlots: config.browserSlots,
  };
  return Object.fromEntries(Object.entries(defaults).filter(([, value]) => value !== undefined));
}

export interface ResolveAccountTextParams {
  repoPath: string;
  text: string;
}

export type ResolvedAccountText = { ok: true; text: string } | { ok: false; reason: string };

/**
 * `{{account:<role>:email|password}}` in typed text becomes the value from the repo config at the moment of typing.
 * Only the placeholder is ever recorded; an unknown role or a missing config fails the step.
 */
export function resolveAccountText({ repoPath, text }: ResolveAccountTextParams): ResolvedAccountText {
  if (!text.includes("{{account:")) {
    return { ok: true, text };
  }
  const read = readRepoConfig({ repoPath });
  if (read.status !== "ok") {
    return { ok: false, reason: read.status === "missing" ? "account placeholder used but .sentra/config.json is missing" : read.message };
  }
  const accounts = allAccountsOf({ config: read.config });
  const unknown: string[] = [];
  const resolved = text.replace(ACCOUNT_PLACEHOLDER, (placeholder: string, role: string, field: string) => {
    const account = accounts[role];
    if (account === undefined) {
      unknown.push(role);
      return placeholder;
    }
    return field === "email" ? account.email : account.password;
  });
  return unknown.length > 0 ? { ok: false, reason: `unknown account role(s) in .sentra/config.json: ${unknown.join(", ")}` } : { ok: true, text: resolved };
}

/** Which `as` roles a run can sign in (an account in an app with a `login` block) and the apps tests may target. */
export interface LoginAvailability {
  loginConfigured: boolean;
  roles: readonly string[];
  apps: RepoApps | null;
}

export function loginAvailabilityOf({ repoPath }: RepoConfigParams): LoginAvailability {
  const read = readRepoConfig({ repoPath });
  if (read.status !== "ok") {
    return { loginConfigured: false, roles: [], apps: null };
  }
  const apps = repoAppsOf({ config: read.config });
  return { loginConfigured: apps.apps.some((app) => app.login !== null), roles: apps.apps.flatMap((app) => app.roles), apps };
}

export interface WithLoginRoleParams {
  text: string;
  role: string;
}

/** `{{account:{role}:…}}` in a login step names the role being signed in. */
export function withLoginRole({ text, role }: WithLoginRoleParams): string {
  return text.replaceAll("{{account:{role}:", `{{account:${role}:`);
}
