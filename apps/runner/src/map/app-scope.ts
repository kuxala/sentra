import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import type { DiffControl, GoAuthorRoute, HandStep, Route, RouteMap, SentraLogin, SignedInCheck, WalkthroughDoc } from "@sentra/contracts";
import type { RepoApp, RepoApps } from "../run/repo-config";
import { discoverRepoRoutesCached } from "./route-cache";

const execFileAsync = promisify(execFile);
const CODE_FILE = /\.([cm]?[jt]sx?|vue|svelte)$/;
const COMPONENT_FILE = /\.(tsx|jsx|vue|svelte)$/;
const TEST_FILE = /\.(spec|test|stories)\.[cm]?[jt]sx?$|\.mock\.|__tests__|test-helpers|\.selector\./;
const ROUTE_PATH = /\bpath\s*[:=]\s*\{?\s*(?:(['"`])([^'"`]*)\1|([A-Za-z_$][\w$]*(?:(?:\.[\w$-]+)|(?:\[['"][^'"]+['"]\]))+))/;
const ROUTE_LOOKBACK_LINES = 8;
const MAX_ROUTE_DEPTH = 3;
const MAX_ROUTES_PER_APP = 12;
const MAX_IMPORT_CHECKS = 60;
const MAX_ROUTED_FILES = 20;
const CONTROL_LINE = /onClick\s*=|data-testid\s*=|aria-label\s*=/;
const CONTROL_NAME = /(?:data-testid|aria-label)\s*=\s*(?:\{\s*)?(['"`])([^'"`{}$]+)\1/;
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const ROUTER_PATH_LINE = "(^|[^A-Za-z0-9_$])path[[:space:]]*[:=]";
const DYNAMIC_SEGMENT = /[:*?]/;

export interface AppFiles {
  app: RepoApp;
  files: string[];
}

export interface AppScope {
  byApp: AppFiles[];
  /** Changed files outside every source root that no app imports. */
  sharedFiles: string[];
  /** Apps with changed files; every app when no file maps to one. */
  affected: RepoApp[];
}

export interface AppScopeParams {
  repoPath: string;
  apps: RepoApps;
  changedFiles: readonly string[];
}

interface GitGrepParams {
  repoPath: string;
  args: string[];
}

async function gitGrep({ repoPath, args }: GitGrepParams): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync("git", ["grep", ...args], { cwd: repoPath, maxBuffer: 8 * 1024 * 1024 });
    return stdout.split("\n").filter((line) => line !== "");
  } catch {
    return [];
  }
}

function isUnder({ file, root }: { file: string; root: string }): boolean {
  return root === "." || file === root || file.startsWith(`${root.replace(/\/$/, "")}/`);
}

function rootOwner({ file, apps }: { file: string; apps: RepoApp[] }): RepoApp | null {
  let best: { app: RepoApp; length: number } | null = null;
  for (const app of apps) {
    for (const root of app.sourceRoots) {
      if (isUnder({ file, root }) && (best === null || root.length > best.length)) {
        best = { app, length: root.length };
      }
    }
  }
  return best?.app ?? null;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The last two module segments an import specifier of the file ends with (`api/x.queries`, `Display/index` -> `Display`). */
function importTailOf({ file }: { file: string }): string {
  const segments = file.replace(CODE_FILE, "").split("/");
  if (segments.at(-1) === "index") {
    segments.pop();
  }
  return segments.slice(-2).join("/");
}

async function importingApps({ repoPath, file, apps }: { repoPath: string; file: string; apps: RepoApp[] }): Promise<RepoApp[]> {
  const pattern = `['"][^'"]*${escapeRegex(importTailOf({ file }))}['"]`;
  const hits = await Promise.all(apps.map(async (app) => ((await gitGrep({ repoPath, args: ["-l", "-E", "-e", pattern, "--", ...app.sourceRoots] })).length > 0 ? [app] : [])));
  return hits.flat();
}

/** Changed files -> apps: by source root, else by the apps that import the file; apps with no file mean every app. */
export async function appScopeOf({ repoPath, apps, changedFiles }: AppScopeParams): Promise<AppScope> {
  if (!apps.multi) {
    const files = [...changedFiles];
    return { byApp: apps.apps.map((app) => ({ app, files })), sharedFiles: [], affected: apps.apps };
  }
  const filesByApp = new Map<string, Set<string>>(apps.apps.map((app) => [app.key, new Set<string>()]));
  const outside: string[] = [];
  for (const file of changedFiles) {
    const owner = rootOwner({ file, apps: apps.apps });
    if (owner === null) {
      outside.push(file);
    } else {
      filesByApp.get(owner.key)?.add(file);
    }
  }
  const checkable = outside.filter((file) => CODE_FILE.test(file) && !TEST_FILE.test(file)).slice(0, MAX_IMPORT_CHECKS);
  const importers = await Promise.all(checkable.map(async (file) => ({ file, apps: await importingApps({ repoPath, file, apps: apps.apps }) })));
  const imported = new Set<string>();
  for (const entry of importers) {
    for (const app of entry.apps) {
      filesByApp.get(app.key)?.add(entry.file);
      imported.add(entry.file);
    }
  }
  const byApp = apps.apps.map((app) => ({ app, files: [...(filesByApp.get(app.key) ?? [])].sort() }));
  const touched = byApp.filter((entry) => entry.files.length > 0).map((entry) => entry.app);
  return { byApp, sharedFiles: outside.filter((file) => !imported.has(file)), affected: touched.length > 0 ? touched : apps.apps };
}

type RouteTable = Map<string, string>;

function flattenRoutes({ value, prefix, table }: { value: unknown; prefix: string; table: RouteTable }): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    const dotted = prefix === "" ? key : `${prefix}.${key}`;
    if (key === "path" && typeof child === "string" && child.startsWith("/")) {
      table.set(prefix, child);
    } else {
      flattenRoutes({ value: child, prefix: dotted, table });
    }
  }
}

function routeTableOf({ repoPath, app }: { repoPath: string; app: RepoApp }): RouteTable {
  const table: RouteTable = new Map();
  for (const source of app.routeSources) {
    const path = join(repoPath, source);
    if (!existsSync(path) || !source.endsWith(".json")) {
      continue;
    }
    try {
      flattenRoutes({ value: JSON.parse(readFileSync(path, "utf8")), prefix: "", table });
    } catch {
      continue;
    }
  }
  return table;
}

/** A router `path:` value: a literal, or the longest dotted run of an expression that is a route-table key. */
function resolveRoutePath({ literal, expression, table }: { literal: string | undefined; expression: string | undefined; table: RouteTable }): string | null {
  if (literal !== undefined) {
    return literal.startsWith("/") ? literal : null;
  }
  const segments = (expression ?? "").replace(/\[['"]([^'"]+)['"]\]/g, ".$1").split(".");
  for (let length = segments.length; length > 0; length -= 1) {
    for (let start = 0; start + length <= segments.length; start += 1) {
      const path = table.get(segments.slice(start, start + length).join("."));
      if (path !== undefined) {
        return path;
      }
    }
  }
  return null;
}

interface TableRoute {
  path: string;
  file: string;
}

/** Router `path:` lines of the app whose value is a literal or a route-table key, resolved through `routeSources`. */
async function tableRoutesOf({ repoPath, app, table }: { repoPath: string; app: RepoApp; table: RouteTable }): Promise<TableRoute[]> {
  if (table.size === 0) {
    return [];
  }
  const hits = await gitGrep({ repoPath, args: ["-n", "-E", "-e", ROUTER_PATH_LINE, "--", ...app.sourceRoots] });
  return hits.flatMap((hit) => {
    const match = /^(.+?):\d+:(.*)$/.exec(hit);
    const file = match?.[1] ?? "";
    if (match === null || !CODE_FILE.test(file) || TEST_FILE.test(file)) {
      return [];
    }
    const route = ROUTE_PATH.exec(match[2] ?? "");
    const path = route === null ? null : resolveRoutePath({ literal: route[2], expression: route[3], table });
    return path === null ? [] : [{ path, file }];
  });
}

function appRouteIdOf({ app, pathPattern }: { app: RepoApp; pathPattern: string }): string {
  return `route-${createHash("sha256").update(app.isDefault ? pathPattern : `${app.key}\0${pathPattern}`).digest("hex").slice(0, 16)}`;
}

export interface AppRouteMapParams {
  repoPath: string;
  runId: string;
  app: RepoApp;
  appUrl: string;
  /** The run's `source-manifest.json`; null skips the route cache. */
  manifestPath: string | null;
}

/** One app's routes: React Router literals under its source roots plus router paths resolved through its `routeSources`; a non-default app's routes carry `app`. */
export async function appRouteMapOf({ repoPath, runId, app, appUrl, manifestPath }: AppRouteMapParams): Promise<RouteMap> {
  const mapped = await discoverRepoRoutesCached({ repoPath, runId, appUrl, manifestPath, sourceRoots: app.sourceRoots });
  const known = new Set(mapped.routes.map((route) => route.pathPattern));
  const filesByPath = new Map<string, Set<string>>();
  for (const { path, file } of await tableRoutesOf({ repoPath, app, table: routeTableOf({ repoPath, app }) })) {
    if (!known.has(path)) {
      filesByPath.set(path, new Set([...(filesByPath.get(path) ?? []), file]));
    }
  }
  const origin = new URL(appUrl).origin;
  const resolved: Route[] = [...filesByPath].map(([pathPattern, files]) => ({
    id: appRouteIdOf({ app, pathPattern }),
    pathPattern,
    concreteUrls: DYNAMIC_SEGMENT.test(pathPattern) ? [] : [new URL(pathPattern, origin).href],
    sources: ["repo"],
    sourceFiles: [...files].sort(),
    dependencyFiles: [],
    mapping: { status: "unknown", reason: "Router path resolved through the app's routeSources table; component association unknown" },
  }));
  const routes = [...mapped.routes, ...resolved]
    .map((route) => ({ ...route, id: appRouteIdOf({ app, pathPattern: route.pathPattern }), ...(app.isDefault ? {} : { app: app.key }) }))
    .sort((left, right) => left.pathPattern.localeCompare(right.pathPattern));
  const gaps = app.isDefault ? mapped.unsupportedRouterDetails : mapped.unsupportedRouterDetails.map((gap) => `app ${app.key}: ${gap}`);
  return { ...mapped, routes, unsupportedRouterDetails: gaps };
}

function componentNameOf({ file }: { file: string }): string {
  const name = basename(file).replace(/\.[^.]+$/, "");
  return name === "index" ? basename(dirname(file)) : name;
}

export interface AppRouteHints {
  routes: GoAuthorRoute[];
  routeFiles: string[];
}

interface RouteHintParams {
  repoPath: string;
  app: RepoApp;
  files: readonly string[];
}

interface Usage {
  file: string;
  line: number;
}

/** Routes of the changed components: the router `path` above a JSX use of the component, following parent components up to 3 levels. */
export async function routeHintsOf({ repoPath, app, files }: RouteHintParams): Promise<AppRouteHints> {
  const table = routeTableOf({ repoPath, app });
  const roots = app.sourceRoots;
  const fileLines = new Map<string, string[]>();
  const linesOf = (file: string): string[] => {
    const cached = fileLines.get(file);
    if (cached !== undefined) {
      return cached;
    }
    const lines = existsSync(join(repoPath, file)) ? readFileSync(join(repoPath, file), "utf8").split("\n") : [];
    fileLines.set(file, lines);
    return lines;
  };
  const routes = new Map<string, GoAuthorRoute>();
  const routerFiles = new Set<string>();
  const usagesOf = async (name: string): Promise<Usage[]> =>
    (await gitGrep({ repoPath, args: ["-n", "-E", "-e", `<${escapeRegex(name)}([[:space:]/>]|$)`, "--", ...roots] })).flatMap((hit) => {
      const match = /^(.+?):(\d+):/.exec(hit);
      return match === null || TEST_FILE.test(match[1] ?? "") ? [] : [{ file: match[1] ?? "", line: Number(match[2]) }];
    });
  const routeAt = ({ file, line }: Usage): string | null => {
    const lines = linesOf(file);
    for (let index = line - 1; index >= Math.max(0, line - 1 - ROUTE_LOOKBACK_LINES); index -= 1) {
      const match = ROUTE_PATH.exec(lines[index] ?? "");
      if (match !== null) {
        return resolveRoutePath({ literal: match[2], expression: match[3], table });
      }
    }
    return null;
  };
  for (const changed of files.filter((file) => COMPONENT_FILE.test(file) && !TEST_FILE.test(file)).slice(0, MAX_ROUTED_FILES)) {
    let frontier = [componentNameOf({ file: changed })];
    const seen = new Set(frontier);
    for (let depth = 0; depth < MAX_ROUTE_DEPTH && frontier.length > 0 && routes.size < MAX_ROUTES_PER_APP; depth += 1) {
      const next: string[] = [];
      for (const name of frontier) {
        for (const usage of await usagesOf(name)) {
          const path = routeAt(usage);
          if (path !== null) {
            routerFiles.add(usage.file);
            if (!routes.has(path)) {
              routes.set(path, { path, via: changed, source: `${usage.file}:${usage.line}` });
            }
            continue;
          }
          const parent = componentNameOf({ file: usage.file });
          if (!seen.has(parent)) {
            seen.add(parent);
            next.push(parent);
          }
        }
      }
      frontier = next;
    }
  }
  return { routes: [...routes.values()].slice(0, MAX_ROUTES_PER_APP), routeFiles: [...app.routeSources, ...[...routerFiles].sort()] };
}

function targetText({ step }: { step: HandStep }): string {
  const target = "click" in step ? step.click : "type" in step ? step.type : null;
  if (target === null) {
    return "";
  }
  if (typeof target === "string") {
    return `testid ${target}`;
  }
  if ("role" in target) {
    return `${target.role} "${target.name}"`;
  }
  return "label" in target ? `"${target.label}"` : "placeholder" in target ? `placeholder "${target.placeholder}"` : `"${target.text}"`;
}

function checkText({ check }: { check: SignedInCheck }): string {
  if ("notUrl" in check) {
    return `the URL leaves ${check.notUrl}`;
  }
  if ("url" in check) {
    return `the URL contains ${check.url}`;
  }
  return "role" in check ? `${check.role} "${check.name}" is visible` : `"${check.text}" is visible`;
}

/** The login block in words, without credentials: placeholders become "the role's email/password". */
export function loginRecipeOf({ login }: { login: SentraLogin | null }): string | null {
  if (login === null) {
    return null;
  }
  const steps = login.steps.map((step) => {
    if ("type" in step) {
      const field = /:password\}\}/.test(step.text) ? "the role's password" : /:email\}\}/.test(step.text) ? "the role's email" : "text";
      return `type ${field} into ${targetText({ step })}`;
    }
    if ("click" in step) {
      return `click ${targetText({ step })}`;
    }
    return "press" in step ? `press ${step.press}` : "";
  });
  return [`open ${login.path}`, ...steps.filter((step) => step !== ""), `signed in when ${checkText({ check: login.signedInCheck })}`].join("; ");
}

export interface ChangedControl {
  file: string;
  line: number;
  name: string | null;
}

/** Added JSX lines of UI files with onClick, data-testid or aria-label: the changed user-facing controls. */
export function changedControlsOf({ patch }: { patch: string }): ChangedControl[] {
  const controls: ChangedControl[] = [];
  let file = "";
  let line = 0;
  for (const text of patch.split("\n")) {
    if (text.startsWith("+++ ")) {
      file = text.replace(/^\+\+\+ (b\/)?/, "");
      continue;
    }
    const hunk = HUNK_HEADER.exec(text);
    if (hunk !== null) {
      line = Number(hunk[1]);
      continue;
    }
    if (text.startsWith("-")) {
      continue;
    }
    if (text.startsWith("+") && COMPONENT_FILE.test(file) && !TEST_FILE.test(file) && CONTROL_LINE.test(text)) {
      controls.push({ file, line, name: CONTROL_NAME.exec(text)?.[2]?.trim() ?? null });
    }
    line += 1;
  }
  return controls;
}

interface StepTouch {
  key: string;
  targets: string[];
  sources: string[];
  interacts: boolean;
}

function stepTouchesOf({ docs }: { docs: readonly WalkthroughDoc[] }): StepTouch[] {
  return docs.flatMap((doc) =>
    doc.steps.filter((step) => !step.manual).map((step) => ({
      key: step.key,
      sources: step.sources.map((source) => source.path),
      interacts: step.actions.some((action) => "click" in action || "clickText" in action || "clickOn" in action || "type" in action),
      targets: step.actions.flatMap((action) => {
        if ("clickText" in action) return [action.clickText];
        if ("clickOn" in action) return [action.clickOn];
        const target = "click" in action ? action.click : "type" in action ? action.type : null;
        if (target === null) return [];
        if (typeof target === "string") return [target];
        return "role" in target ? [target.name] : "label" in target ? [target.label] : "placeholder" in target ? [target.placeholder] : [target.text];
      }).map((target) => target.toLowerCase()),
    })),
  );
}

export interface ControlCoverageParams {
  controls: readonly ChangedControl[];
  docs: readonly WalkthroughDoc[];
  appOf: (file: string) => string | null;
}

/** A named control is covered by a step targeting that name; an unnamed one by an interacting step whose sources list its file. */
export function controlCoverageOf({ controls, docs, appOf }: ControlCoverageParams): DiffControl[] {
  const steps = stepTouchesOf({ docs });
  return controls.map((control) => {
    const name = control.name?.toLowerCase() ?? null;
    const coveredBy = steps
      .filter((step) => (name === null ? step.interacts && step.sources.includes(control.file) : step.targets.some((target) => target === name || target.includes(name) || name.includes(target))))
      .map((step) => step.key);
    return { file: control.file, line: control.line, name: control.name, app: appOf(control.file), coveredBy };
  });
}
