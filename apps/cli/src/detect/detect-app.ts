import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CliConfig, DetectedApp, DetectResult, Framework, PackageManager } from "@sentra/contracts";
import { FRAMEWORK_RULES, buildStartCommandTemplate, frameworkRuleFor } from "./frameworks";

/**
 * Decide how to start the app in a repository: package manager, script, framework, port binding
 * and the start command template carrying `{port}`. Files are read, nothing is executed.
 */

export interface DetectAppParams {
  repoPath: string;
  config: CliConfig;
}

interface PackageJson {
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  hasWorkspaces: boolean;
}

type PackageJsonRead =
  | { kind: "ok"; packageJson: PackageJson }
  | { kind: "invalid-json"; message: string };

interface NotFoundParams {
  reason: string;
  hint: string;
}

interface LockfileRule {
  fileName: string;
  packageManager: PackageManager;
}

interface PackageManagerParams {
  appDirPath: string;
  repoPath: string;
}

interface WorkspaceRootParams {
  appDirPath: string;
  repoPath: string;
  appPackage: PackageJson;
}

interface DependencySets {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

const LOCKFILE_RULES: readonly LockfileRule[] = [
  { fileName: "pnpm-lock.yaml", packageManager: "pnpm" },
  { fileName: "yarn.lock", packageManager: "yarn" },
  { fileName: "bun.lockb", packageManager: "bun" },
  { fileName: "bun.lock", packageManager: "bun" },
];

/** Prepended commands that do not start the framework themselves. */
const COMMAND_PREFIXES: readonly string[] = ["cross-env", "npx"];
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SAFE_SCRIPT_NAME = /^[A-Za-z0-9:_-]+$/;

export function detectApp({ repoPath, config }: DetectAppParams): DetectResult {
  const appDirPath = join(repoPath, config.appDir);
  const packageJsonPath = join(appDirPath, "package.json");
  if (!existsSync(packageJsonPath)) {
    return notFound({
      reason: `no package.json in ${appDirPath}`,
      hint: "set appDir in sentra.config.json",
    });
  }

  const read = readPackageJson(packageJsonPath);
  if (read.kind === "invalid-json") {
    return notFound({
      reason: `invalid package.json: ${read.message}`,
      hint: "fix package.json, or set startCommand in sentra.config.json",
    });
  }
  const packageJson = read.packageJson;
  const packageManager = detectPackageManager({ appDirPath, repoPath });

  if (config.startCommand !== undefined) {
    const app: DetectedApp = {
      appDir: config.appDir,
      packageManager,
      scriptName: "custom",
      framework: "unknown",
      portBinding: "flag",
      startCommandTemplate: config.startCommand,
      source: "config",
      warnings: [],
    };
    return { kind: "detected", app };
  }

  const scriptName =
    packageJson.scripts.dev !== undefined
      ? "dev"
      : packageJson.scripts.start !== undefined
        ? "start"
        : undefined;
  if (scriptName === undefined) {
    return notFound({
      reason: "no dev or start script",
      hint: isScriptlessWorkspaceRoot({ appDirPath, repoPath, appPackage: packageJson })
        ? "set appDir to your app's folder in sentra.config.json"
        : "add startCommand (with {port}) to sentra.config.json",
    });
  }
  if (!SAFE_SCRIPT_NAME.test(scriptName)) {
    return notFound({
      reason: `script name ${scriptName} is not safe to pass to a shell`,
      hint: "set startCommand (with {port}) in sentra.config.json",
    });
  }

  const scriptCommand = packageJson.scripts[scriptName] ?? "";
  const framework: Framework =
    frameworkFromCommand(scriptCommand) ?? frameworkFromDependencies(packageJson) ?? "unknown";
  const rule = frameworkRuleFor(framework);
  const warnings: string[] = [];
  const setsOwnPort = scriptSetsOwnPort(scriptCommand);
  if (setsOwnPort) {
    warnings.push(
      `the ${scriptName} script sets its own port; set startCommand in sentra.config.json if Sentra cannot reach the app`,
    );
  }
  const app: DetectedApp = {
    appDir: config.appDir,
    packageManager,
    scriptName,
    framework,
    portBinding: setsOwnPort ? "env" : rule.portBinding,
    startCommandTemplate: buildStartCommandTemplate({
      packageManager,
      scriptName,
      args: setsOwnPort ? [] : rule.portArgs,
    }),
    source: "detected",
    warnings,
  };
  return { kind: "detected", app };
}

function notFound({ reason, hint }: NotFoundParams): DetectResult {
  return { kind: "not-found", reason, hint };
}

function readPackageJson(path: string): PackageJsonRead {
  const text = readFileSync(path, "utf8");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {
      kind: "invalid-json",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  return { kind: "ok", packageJson: normalizePackageJson(value) };
}

function readPackageJsonIfPresent(path: string): PackageJson | null {
  if (!existsSync(path)) return null;
  const read = readPackageJson(path);
  return read.kind === "ok" ? read.packageJson : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const entries: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") entries[key] = entry;
  }
  return entries;
}

function normalizePackageJson(value: unknown): PackageJson {
  const record = isRecord(value) ? value : {};
  return {
    scripts: stringRecord(record.scripts),
    dependencies: stringRecord(record.dependencies),
    devDependencies: stringRecord(record.devDependencies),
    hasWorkspaces: Array.isArray(record.workspaces) || isRecord(record.workspaces),
  };
}

function hasDevOrStartScript(scripts: Record<string, string>): boolean {
  return scripts.dev !== undefined || scripts.start !== undefined;
}

/**
 * A repository whose root is a workspace root has no script to start: the app lives in a
 * workspace folder, which `appDir` names.
 */
function isScriptlessWorkspaceRoot({
  appDirPath,
  repoPath,
  appPackage,
}: WorkspaceRootParams): boolean {
  const rootPackage =
    appDirPath === repoPath
      ? appPackage
      : readPackageJsonIfPresent(join(repoPath, "package.json"));
  return (
    rootPackage !== null &&
    rootPackage.hasWorkspaces &&
    !hasDevOrStartScript(rootPackage.scripts)
  );
}

function detectPackageManager({ appDirPath, repoPath }: PackageManagerParams): PackageManager {
  for (const directory of [appDirPath, repoPath]) {
    const match = LOCKFILE_RULES.find((rule) => existsSync(join(directory, rule.fileName)));
    if (match !== undefined) return match.packageManager;
  }
  return "npm";
}

/** The first token that can start the framework, skipping env assignments and prefixes. */
function commandToken(scriptCommand: string): string | undefined {
  for (const token of scriptCommand.trim().split(/\s+/)) {
    if (token === "" || COMMAND_PREFIXES.includes(token) || ENV_ASSIGNMENT.test(token)) continue;
    return token;
  }
  return undefined;
}

function frameworkFromCommand(scriptCommand: string): Framework | null {
  const token = commandToken(scriptCommand);
  if (token === undefined) return null;
  const rule = FRAMEWORK_RULES.find((candidate) => candidate.scriptTokens.includes(token));
  return rule?.framework ?? null;
}

function frameworkFromDependencies({
  dependencies,
  devDependencies,
}: DependencySets): Framework | null {
  const rule = FRAMEWORK_RULES.find((candidate) =>
    candidate.dependencies.some(
      (name) => dependencies[name] !== undefined || devDependencies[name] !== undefined,
    ),
  );
  return rule?.framework ?? null;
}

function scriptSetsOwnPort(scriptCommand: string): boolean {
  return (
    scriptCommand.includes("--port") ||
    scriptCommand.includes("-p ") ||
    scriptCommand.includes("PORT=")
  );
}
