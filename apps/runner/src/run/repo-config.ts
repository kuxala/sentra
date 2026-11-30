import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SentraRepoConfigSchema } from "@sentra/contracts";
import type { SentraRepoConfig } from "@sentra/contracts";

const CONFIG_RELATIVE_PATH = join(".sentra", "config.json");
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

/** The `run init` fields the config supplies. `accounts` and `notes` never enter a request. */
export function runInitDefaults({ config }: { config: SentraRepoConfig }): Record<string, unknown> {
  const defaults: Record<string, unknown> = {
    appUrl: config.appUrl,
    startCommand: config.startCommand,
    readyPorts: config.readyPorts,
    preStartCheck: config.preStartCheck,
    extraOrigins: config.extraOrigins,
    allowLocalWrites: config.allowLocalWrites,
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
  const accounts = read.config.accounts ?? {};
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

/** Which `as` roles a run can sign in: the repo config has a `login` block and an account per listed role. */
export interface LoginAvailability {
  loginConfigured: boolean;
  roles: readonly string[];
}

export function loginAvailabilityOf({ repoPath }: RepoConfigParams): LoginAvailability {
  const read = readRepoConfig({ repoPath });
  if (read.status !== "ok") {
    return { loginConfigured: false, roles: [] };
  }
  return { loginConfigured: read.config.login !== undefined, roles: Object.keys(read.config.accounts ?? {}) };
}

export interface WithLoginRoleParams {
  text: string;
  role: string;
}

/** `{{account:{role}:…}}` in a login step names the role being signed in. */
export function withLoginRole({ text, role }: WithLoginRoleParams): string {
  return text.replaceAll("{{account:{role}:", `{{account:${role}:`);
}
