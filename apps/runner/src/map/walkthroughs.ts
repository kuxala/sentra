import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  WalkthroughBriefSchema,
  WalkthroughDocFileSchema,
  WalkthroughDocSchema,
  WalkthroughIndexSchema,
} from "@sentra/contracts";
import type {
  HandTestFile,
  ProfilesDocument,
  RouteMap,
  RunConfig,
  WalkthroughBrief,
  WalkthroughDoc,
  WalkthroughFileKind,
  WalkthroughKeyMapping,
  WalkthroughIndex,
  WalkthroughRunDoc,
  WalkthroughRunFile,
  WalkthroughRunStep,
  SkippedWalkthrough,
  WalkthroughSource,
  WalkthroughStatusEntry,
  WalkthroughStatusResult,
  WalkthroughStep,
  WalkthroughValidateResult,
} from "@sentra/contracts";
import { runGit } from "../instances/git-exec";
import { sentraDirOf, writeJsonAtomic } from "../run/run-folder";
import { resolveTargetApp } from "../browser/target-app";
import { loginAvailabilityOf } from "../run/repo-config";
import type { RepoApp, RepoApps } from "../run/repo-config";
import { handTestIssues, withDeclaredRoutes } from "./compile-plan";
import type { DeclaredPathApp } from "./compile-plan";
import { resolveStepKeys } from "./walkthrough-keys";

/**
 * Persistent QA walkthroughs in `<repo>/.sentra/walkthroughs/` (JSON only): freshness by git blob, validation with the
 * `plan compile` rules, and the deterministic step -> hand test compile. No model, no network.
 */

const STAGED_ROUTE_THRESHOLD = 10;
const BRIEF_FILE = "brief.json";
const INDEX_FILE = "index.json";

export function walkthroughDirOf({ repoPath }: { repoPath: string }): string {
  return join(sentraDirOf({ repoPath }), "walkthroughs");
}

function kindOf({ file }: { file: string }): WalkthroughFileKind | null {
  if (file === BRIEF_FILE) {
    return "brief";
  }
  if (file === INDEX_FILE) {
    return "index";
  }
  return WalkthroughDocFileSchema.safeParse(file).success ? "doc" : null;
}

type ParsedWalkthroughFile =
  | { kind: "brief"; value: WalkthroughBrief }
  | { kind: "index"; value: WalkthroughIndex }
  | { kind: "doc"; value: WalkthroughDoc };

type JsonRead = { status: "missing" } | { status: "unreadable"; message: string } | { status: "ok"; value: unknown };

function readJson({ path }: { path: string }): JsonRead {
  if (!existsSync(path)) {
    return { status: "missing" };
  }
  try {
    return { status: "ok", value: JSON.parse(readFileSync(path, "utf8")) };
  } catch (error) {
    return { status: "unreadable", message: error instanceof Error ? error.message : String(error) };
  }
}

/** `$.steps[2].actions[0]` */
function jsonPathOf({ path }: { path: readonly PropertyKey[] }): string {
  return `$${path.map((segment) => (typeof segment === "number" ? `[${segment}]` : `.${String(segment)}`)).join("")}`;
}

type SchemaParse = { ok: true; parsed: ParsedWalkthroughFile } | { ok: false; issues: string[] };

function parseByKind({ kind, value }: { kind: WalkthroughFileKind; value: unknown }): SchemaParse {
  const issuesOf = (issues: readonly { path: readonly PropertyKey[]; message: string }[]): string[] =>
    issues.map((issue) => `${jsonPathOf({ path: issue.path })}: ${issue.message}`);
  if (kind === "brief") {
    const result = WalkthroughBriefSchema.safeParse(value);
    return result.success ? { ok: true, parsed: { kind, value: result.data } } : { ok: false, issues: issuesOf(result.error.issues) };
  }
  if (kind === "index") {
    const result = WalkthroughIndexSchema.safeParse(value);
    return result.success ? { ok: true, parsed: { kind, value: result.data } } : { ok: false, issues: issuesOf(result.error.issues) };
  }
  const result = WalkthroughDocSchema.safeParse(value);
  return result.success ? { ok: true, parsed: { kind, value: result.data } } : { ok: false, issues: issuesOf(result.error.issues) };
}

function readParsed({ dir, file, kind }: { dir: string; file: string; kind: WalkthroughFileKind }): ParsedWalkthroughFile | null {
  const read = readJson({ path: join(dir, file) });
  if (read.status !== "ok") {
    return null;
  }
  const parsed = parseByKind({ kind, value: read.value });
  return parsed.ok ? parsed.parsed : null;
}

/** Covered files plus, for a doc, every step source: the paths whose blobs decide freshness. */
function sourcesOf({ parsed }: { parsed: ParsedWalkthroughFile }): WalkthroughSource[] {
  return parsed.kind === "doc"
    ? [...parsed.value.coveredFiles, ...parsed.value.steps.flatMap((step) => step.sources)]
    : parsed.value.coveredFiles;
}

function isRepoFile({ repoPath, path }: { repoPath: string; path: string }): boolean {
  try {
    return statSync(join(repoPath, path)).isFile();
  } catch {
    return false;
  }
}

/** Current `git hash-object` per path (execFile, no shell); null for a path that is gone or could not be hashed. */
async function currentBlobs({ repoPath, paths }: { repoPath: string; paths: readonly string[] }): Promise<Map<string, string | null>> {
  const unique = [...new Set(paths)];
  const present = unique.filter((path) => isRepoFile({ repoPath, path }));
  const blobs = new Map<string, string | null>(unique.map((path) => [path, null]));
  if (present.length === 0) {
    return blobs;
  }
  const result = await runGit({ cwd: repoPath, args: ["hash-object", "--", ...present] });
  if (!result.ok) {
    return blobs;
  }
  const lines = result.stdout.trim().split("\n");
  present.forEach((path, index) => blobs.set(path, lines[index]?.trim() || null));
  return blobs;
}

interface EntryRead {
  entry: WalkthroughStatusEntry;
  parsed: ParsedWalkthroughFile | null;
}

/** True when none of the paths was ever in HEAD's history: they come from another branch, not from a deletion here. */
async function neverOnBranch({ repoPath, paths }: { repoPath: string; paths: readonly string[] }): Promise<boolean> {
  const result = await runGit({ cwd: repoPath, args: ["log", "-1", "--format=%H", "HEAD", "--", ...paths] });
  return result.ok && result.stdout.trim() === "";
}

/** Stale when it does not parse, was never validated, or any source blob differs or is gone; a doc whose gone sources never existed on this branch is absent. */
async function readEntry({ repoPath, dir, file, kind }: { repoPath: string; dir: string; file: string; kind: WalkthroughFileKind }): Promise<EntryRead> {
  if (!existsSync(join(dir, file))) {
    return { entry: { file, kind, status: "missing", changed: [] }, parsed: null };
  }
  const parsed = readParsed({ dir, file, kind });
  if (parsed === null) {
    const read = readJson({ path: join(dir, file) });
    const schema = read.status === "ok" ? parseByKind({ kind, value: read.value }) : null;
    const invalid = schema === null ? ["$: not valid JSON"] : schema.ok ? [] : schema.issues;
    return { entry: { file, kind, status: "stale", changed: [], invalid }, parsed: null };
  }
  const sources = sourcesOf({ parsed });
  const blobs = await currentBlobs({ repoPath, paths: sources.map((source) => source.path) });
  const changed = [...new Set(sources.filter((source) => source.blob === null || blobs.get(source.path) !== source.blob).map((source) => source.path))];
  const gone = changed.filter((path) => !isRepoFile({ repoPath, path }));
  if (kind === "doc" && gone.length > 0 && (await neverOnBranch({ repoPath, paths: gone }))) {
    return { entry: { file, kind, status: "absent", changed: gone }, parsed };
  }
  const fresh = changed.length === 0 && parsed.value.validatedAt !== null;
  return { entry: { file, kind, status: fresh ? "fresh" : "stale", changed }, parsed };
}

function docFilesOnDisk({ dir }: { dir: string }): string[] {
  return existsSync(dir) ? readdirSync(dir).filter((name) => kindOf({ file: name }) === "doc").sort() : [];
}

interface StatusRead {
  result: WalkthroughStatusResult;
  brief: WalkthroughBrief | null;
  index: WalkthroughIndex | null;
  docs: Map<string, WalkthroughDoc>;
}

/** Run context the current authoring rules are checked against (`walkthrough validate` uses the same); stale docs that parse get their `walkthrough validate` issues too. */
export interface WalkthroughRuleContext {
  routeMap: RouteMap;
  config: RunConfig;
  profiles: ProfilesDocument;
}

export interface WalkthroughStatusParams {
  repoPath: string;
  routeCount: number;
  /** When given, a fresh doc that breaks a current rule reads as stale with its `invalid` issues. */
  rules?: WalkthroughRuleContext;
}

async function readStatus({ repoPath, routeCount, rules }: WalkthroughStatusParams): Promise<StatusRead> {
  const dir = walkthroughDirOf({ repoPath });
  const [brief, index] = await Promise.all([
    readEntry({ repoPath, dir, file: BRIEF_FILE, kind: "brief" }),
    readEntry({ repoPath, dir, file: INDEX_FILE, kind: "index" }),
  ]);
  const indexValue = index.parsed?.kind === "index" ? index.parsed.value : null;
  const docFiles = indexValue === null ? docFilesOnDisk({ dir }) : [...indexValue.docs].sort((left, right) => left.order - right.order).map((doc) => doc.file);
  const docReads = await Promise.all(docFiles.map((file) => readEntry({ repoPath, dir, file, kind: "doc" })));
  const docs = new Map<string, WalkthroughDoc>();
  for (const read of docReads) {
    if (read.parsed?.kind === "doc") {
      docs.set(read.entry.file, read.parsed.value);
    }
  }
  const checked = docReads.map(({ entry, parsed }): WalkthroughStatusEntry => {
    if (rules === undefined || (entry.status !== "fresh" && entry.status !== "stale") || parsed?.kind !== "doc") {
      return entry;
    }
    const invalid = [...sourcePathIssues({ repoPath, parsed }), ...docIssues({ dir, file: entry.file, doc: parsed.value, ...rules })];
    return invalid.length === 0 ? entry : { ...entry, status: "stale", invalid };
  });
  return {
    result: {
      dir,
      routeCount,
      mode: routeCount > STAGED_ROUTE_THRESHOLD ? "staged" : "single",
      entries: [brief.entry, index.entry, ...checked],
    },
    brief: brief.parsed?.kind === "brief" ? brief.parsed.value : null,
    index: indexValue,
    docs,
  };
}

export function absentReason({ changed }: { changed: readonly string[] }): string {
  return `covers files absent on this branch (never in HEAD history): ${changed.join(", ")}`;
}

export async function walkthroughStatus(params: WalkthroughStatusParams): Promise<WalkthroughStatusResult> {
  return (await readStatus(params)).result;
}

export interface ValidateWalkthroughParams {
  repoPath: string;
  file: string;
  routeMap: RouteMap;
  config: RunConfig;
  profiles: ProfilesDocument;
}

export type ValidateWalkthroughOutcome =
  | { ok: true; result: WalkthroughValidateResult }
  | { ok: false; code: "invalid-request" | "walkthrough-invalid"; issues: string[] };

const MOBILE_PROFILE_IDS: ReadonlySet<string> = new Set(["mobile-layout", "android-chrome"]);
const SLOW_PROFILE_IDS: ReadonlySet<string> = new Set(["slow-connection"]);

interface HandTestOfParams {
  step: WalkthroughStep;
  /** The key compiled into the plan (`resolveStepKeys`); absent means the authored key. */
  name?: string;
  /** Absent keeps every authored profile (validation); false runs desktop only unless the step says `mobile: true`. */
  keepMobile?: boolean;
  /** False drops the slow-connection profile (diff scope, network code untouched, not opted in). */
  keepSlow?: boolean;
  /** Profiles the repo config opts into: always kept. */
  optInProfiles?: readonly string[];
  /** The doc's `as`; the step's own `as` wins. */
  docAs?: string;
  /** The doc's `app`; the step's own `app` wins. */
  docApp?: string;
}

function runProfilesOf({ step, keepMobile, keepSlow, optInProfiles = [] }: HandTestOfParams): WalkthroughStep["profiles"] {
  const dropMobile = keepMobile === false && step.mobile !== true;
  const dropSlow = keepSlow === false;
  const kept = step.profiles.filter((profile) => optInProfiles.includes(profile) || !((dropMobile && MOBILE_PROFILE_IDS.has(profile)) || (dropSlow && SLOW_PROFILE_IDS.has(profile))));
  return kept.length === 0 ? step.profiles : kept;
}

function handTestOf({ step, name, keepMobile, keepSlow, optInProfiles, docAs, docApp }: HandTestOfParams): HandTestFile {
  const as = step.as ?? docAs;
  const app = step.app ?? docApp;
  return {
    name: name ?? step.key,
    profiles: runProfilesOf({ step, keepMobile, keepSlow, optInProfiles }),
    steps: step.actions,
    ...(step.timeoutMs === undefined ? {} : { timeoutMs: step.timeoutMs }),
    ...(as === undefined ? {} : { as }),
    ...(app === undefined ? {} : { app }),
  };
}

interface UiLoginIssueParams {
  step: WalkthroughStep;
  loginPath: string | null;
}

/**
 * A step that types an account placeholder logs in through the UI. Only a step that opens the configured login page
 * (a walkthrough of the login page itself) may; every other step declares `as: <role>` and starts signed in.
 */
const SUBMIT_LOGIN = /log ?in|sign ?in/i;
const MIN_KEYSTROKE_RUN = 4;

function keystrokeRun({ step }: { step: WalkthroughStep }): number {
  let longest = 0;
  let current = 0;
  for (const action of step.actions) {
    current = "press" in action && action.press.length === 1 ? current + 1 : 0;
    longest = Math.max(longest, current);
  }
  return longest;
}

function submitsLogin(action: WalkthroughStep["actions"][number]): boolean {
  return "click" in action && SUBMIT_LOGIN.test(JSON.stringify(action.click));
}

function uiLoginIssue({ step, loginPath }: UiLoginIssueParams): string | null {
  if (keystrokeRun({ step }) >= MIN_KEYSTROKE_RUN) {
    return "types text one key at a time; type secrets with `{{account:<role>:...}}` placeholders and declare `as: <role>` instead of logging in";
  }
  const typesAccount = step.actions.some((action) => "type" in action && action.text.includes("{{account:"));
  const first = step.actions[0];
  const opensLoginPage = loginPath !== null && first !== undefined && "open" in first && first.open.split(/[?#]/)[0] === loginPath;
  if (!typesAccount && !opensLoginPage) {
    return null;
  }
  const submitIndex = step.actions.findIndex(submitsLogin);
  const continuesPastLogin = submitIndex !== -1 && submitIndex < step.actions.length - 1;
  if (opensLoginPage && !continuesPastLogin) {
    return null;
  }
  if (!typesAccount && !continuesPastLogin) {
    return null;
  }
  return "logs in through the UI; remove the login steps and declare `as: <role>` (only a walkthrough of the login page itself writes login steps)";
}

function sourcePathIssues({ repoPath, parsed }: { repoPath: string; parsed: ParsedWalkthroughFile }): string[] {
  const missing = ({ path, at }: { path: string; at: string }): string[] =>
    isRepoFile({ repoPath, path }) ? [] : [`${at}: ${path} is not a file in the repo`];
  const issues = parsed.value.coveredFiles.flatMap((source, index) => missing({ path: source.path, at: `$.coveredFiles[${index}].path` }));
  if (parsed.kind === "doc") {
    parsed.value.steps.forEach((step, stepIndex) => {
      step.sources.forEach((source, index) => issues.push(...missing({ path: source.path, at: `$.steps[${stepIndex}].sources[${index}].path` })));
    });
  }
  if (parsed.kind === "brief") {
    parsed.value.facts.forEach((fact, factIndex) => {
      fact.sources.forEach((path, index) => issues.push(...missing({ path, at: `$.facts[${factIndex}].sources[${index}]` })));
    });
  }
  return issues;
}

interface DocCheckParams {
  dir: string;
  file: string;
  doc: WalkthroughDoc;
  routeMap: RouteMap;
  config: RunConfig;
  profiles: ProfilesDocument;
}

interface PathsOfApp {
  app: RepoApp | null;
  paths: string[];
}

/** Open path -> its non-default app: declared routes of those paths belong to that app. */
function appsOfPaths({ entries }: { entries: PathsOfApp[] }): Record<string, DeclaredPathApp> {
  const apps: Record<string, DeclaredPathApp> = {};
  for (const { app, paths } of entries) {
    if (app === null || app.isDefault || app.appUrl === null) {
      continue;
    }
    for (const path of paths) apps[path] = { app: app.key, appUrl: app.appUrl };
  }
  return apps;
}

interface StepAppParams {
  apps: RepoApps | null;
  app: string | undefined;
  as: string | undefined;
}

/** The app a step or test runs on, by the execution rule; null when it does not resolve (the compile rules report why). */
function stepAppOf({ apps, app, as }: StepAppParams): RepoApp | null {
  if (apps === null) {
    return null;
  }
  const target = resolveTargetApp({ apps, app, as });
  return target.ok ? target.app : null;
}

/** `open` paths of a doc's runnable steps: declared routes, accepted even when the mapper missed them. */
function stepOpenPaths({ steps }: { steps: WalkthroughStep[] }): string[] {
  return steps.filter((step) => !step.manual).flatMap((step) => step.actions.flatMap((action) => ("open" in action ? [action.open] : [])));
}

/** Cross-file rules of a doc: listed in a valid index under its code, keys unique across docs, every runnable step compiles. */
function docIssues({ dir, file, doc, routeMap: mappedRoutes, config, profiles }: DocCheckParams): string[] {
  const index = readParsed({ dir, file: INDEX_FILE, kind: "index" });
  if (index?.kind !== "index") {
    return [`$: ${INDEX_FILE} is missing or invalid; write and validate it before its docs`];
  }
  const brief = readParsed({ dir, file: BRIEF_FILE, kind: "brief" });
  const briefRoutes = brief?.kind === "brief" ? (brief.value.routes ?? []) : [];
  const logins = loginAvailabilityOf({ repoPath: config.repoPath });
  const appOfStep = (step: WalkthroughStep): RepoApp | null => stepAppOf({ apps: logins.apps, app: step.app ?? doc.app, as: step.as ?? doc.as });
  const pathApps = appsOfPaths({ entries: doc.steps.filter((step) => !step.manual).map((step) => ({ app: appOfStep(step), paths: stepOpenPaths({ steps: [step] }) })) });
  const { routeMap } = withDeclaredRoutes({ routeMap: mappedRoutes, paths: [...briefRoutes, ...stepOpenPaths({ steps: doc.steps })], appUrl: config.appUrl, pathApps });
  const issues: string[] = [];
  const listed = index.value.docs.find((entry) => entry.file === file);
  if (listed === undefined) {
    issues.push(`$: ${file} is not listed in ${INDEX_FILE}`);
  } else if (listed.code !== doc.code) {
    issues.push(`$.code: ${INDEX_FILE} lists ${file} with code ${listed.code}, not ${doc.code}`);
  }
  const otherCodes = index.value.docs.filter((entry) => entry.file !== file && entry.code === doc.code);
  for (const other of otherCodes) {
    issues.push(`$.code: code ${doc.code} belongs to ${other.file} in ${INDEX_FILE}`);
  }
  const keyOwners = new Map<string, string>();
  for (const entry of index.value.docs) {
    if (entry.file === file) {
      continue;
    }
    const other = readParsed({ dir, file: entry.file, kind: "doc" });
    if (other?.kind === "doc") {
      for (const step of other.value.steps) {
        keyOwners.set(step.key, entry.file);
      }
    }
  }
  const compiledKeys = resolveStepKeys({
    authoredKeys: [...index.value.docs]
      .sort((left, right) => left.order - right.order)
      .flatMap((entry) => {
        const candidate = entry.file === file ? { kind: "doc" as const, value: doc } : readParsed({ dir, file: entry.file, kind: "doc" });
        return candidate?.kind === "doc" ? candidate.value.steps.map((step) => step.key) : [];
      }),
  });
  doc.steps.forEach((step, index) => {
    const owner = keyOwners.get(step.key);
    if (owner !== undefined) {
      issues.push(`$.steps[${index}].key: ${step.key} is also a key in ${owner}`);
    }
    if (step.manual) {
      return;
    }
    const uiLogin = uiLoginIssue({ step, loginPath: appOfStep(step)?.login?.path ?? null });
    if (uiLogin !== null) {
      issues.push(`$.steps[${index}].actions: ${uiLogin}`);
    }
    for (const issue of handTestIssues({ test: handTestOf({ step, name: compiledKeys.get(step.key), docAs: doc.as, docApp: doc.app }), routeMap, config, profiles, logins })) {
      issues.push(`$.steps[${index}].actions: ${issue.message}`);
    }
  });
  return issues;
}

function withBlobs({ sources, blobs }: { sources: WalkthroughSource[]; blobs: Map<string, string | null> }): WalkthroughSource[] {
  return sources.map((source) => ({ path: source.path, blob: blobs.get(source.path) ?? null }));
}

function stamped({ parsed, blobs, validatedAt }: { parsed: ParsedWalkthroughFile; blobs: Map<string, string | null>; validatedAt: string }): unknown {
  const coveredFiles = withBlobs({ sources: parsed.value.coveredFiles, blobs });
  if (parsed.kind === "doc") {
    const steps = parsed.value.steps.map((step) => ({ ...step, sources: withBlobs({ sources: step.sources, blobs }) }));
    return { ...parsed.value, coveredFiles, steps, validatedAt };
  }
  return { ...parsed.value, coveredFiles, validatedAt };
}

/**
 * `walkthrough validate`: parse the file by kind, apply the cross-file rules, and only on success write the current blobs
 * and `validatedAt` into it. Every issue is returned as `<json path>: <message>`.
 */
export async function validateWalkthroughFile({ repoPath, file, routeMap, config, profiles }: ValidateWalkthroughParams): Promise<ValidateWalkthroughOutcome> {
  const kind = kindOf({ file });
  if (kind === null) {
    return { ok: false, code: "invalid-request", issues: [`$: ${file} is not ${BRIEF_FILE}, ${INDEX_FILE} or NN-<slug>.json in the walkthrough folder`] };
  }
  const dir = walkthroughDirOf({ repoPath });
  const read = readJson({ path: join(dir, file) });
  if (read.status === "missing") {
    return { ok: false, code: "walkthrough-invalid", issues: [`$: ${join(dir, file)} does not exist`] };
  }
  if (read.status === "unreadable") {
    return { ok: false, code: "walkthrough-invalid", issues: [`$: not valid JSON (${read.message})`] };
  }
  const schema = parseByKind({ kind, value: read.value });
  if (!schema.ok) {
    return { ok: false, code: "walkthrough-invalid", issues: schema.issues };
  }
  const { parsed } = schema;
  const issues = sourcePathIssues({ repoPath, parsed });
  if (parsed.kind === "doc") {
    issues.push(...docIssues({ dir, file, doc: parsed.value, routeMap, config, profiles }));
  }
  if (issues.length > 0) {
    return { ok: false, code: "walkthrough-invalid", issues };
  }
  const sources = sourcesOf({ parsed });
  const blobs = await currentBlobs({ repoPath, paths: sources.map((source) => source.path) });
  const unhashed = [...blobs.entries()].filter(([, blob]) => blob === null).map(([path]) => `$: git hash-object failed for ${path}`);
  if (unhashed.length > 0) {
    return { ok: false, code: "walkthrough-invalid", issues: unhashed };
  }
  const validatedAt = new Date().toISOString();
  writeJsonAtomic({ path: join(dir, file), value: stamped({ parsed, blobs, validatedAt }) });
  return { ok: true, result: { file, kind, validatedAt } };
}

export interface CompileWalkthroughsParams {
  repoPath: string;
  routeCount: number;
  config: RunConfig;
  /** Diff scope: the changed files. A doc none of whose sources is among them is skipped, fresh or not. */
  diffFiles?: readonly string[];
  /** The diff touches responsive/mobile files: every step keeps its mobile profiles. */
  keepMobile?: boolean;
  /** The diff touches loading/network files: every step keeps its slow-connection profile. */
  keepSlow?: boolean;
  optInProfiles?: readonly string[];
}

export type CompileWalkthroughsOutcome =
  | { ok: true; tests: HandTestFile[]; runFile: WalkthroughRunFile; declaredPaths: string[]; pathApps: Record<string, DeclaredPathApp>; skipped: SkippedWalkthrough[]; droppedProfiles: string[]; keyMappings: WalkthroughKeyMapping[] }
  | { ok: false; code: string; message: string };

interface CompiledStepParams {
  step: WalkthroughStep;
  config: RunConfig;
  compiledKey: string;
}

function compiledStep({ step: authored, config, compiledKey }: CompiledStepParams): WalkthroughRunStep {
  const step = compiledKey === authored.key ? authored : { ...authored, key: compiledKey, authoredKey: authored.key };
  if (step.manual) {
    return { ...step, compiled: "manual", skipReason: step.manualReason ?? "manual step" };
  }
  if (step.destructive && config.targetMode === "public") {
    return { ...step, compiled: "destructive-skipped", skipReason: `destructive step skipped on a public target (precondition: ${step.precondition ?? "none"})` };
  }
  // Local run with no declared fixture and writes off: the runner would deny the write, so the step cannot be tested here.
  if (step.destructive && !config.fixture.declared && !config.allowWrites && !config.allowLocalWrites) {
    return { ...step, compiled: "destructive-skipped", skipReason: `destructive step skipped: no disposable fixture declared, so its write would be denied (precondition: ${step.precondition ?? "none"})` };
  }
  return { ...step, compiled: "runner", skipReason: null };
}

/**
 * `plan compile --walkthroughs true`: every doc listed in `index.json` must be present, validated and fresh (the
 * `walkthrough status` rules); each runnable step becomes a hand test named by its key. Pure apart from reading files.
 */
function unrelatedToDiff({ doc, diffFiles }: { doc: WalkthroughDoc | undefined; diffFiles: readonly string[] | undefined }): boolean {
  if (diffFiles === undefined || doc === undefined) {
    return false;
  }
  const changed = new Set(diffFiles);
  return !sourcesOf({ parsed: { kind: "doc", value: doc } }).some((source) => changed.has(source.path));
}

export async function compileWalkthroughs({ repoPath, routeCount, config, diffFiles, keepMobile, keepSlow, optInProfiles }: CompileWalkthroughsParams): Promise<CompileWalkthroughsOutcome> {
  const status = await readStatus({ repoPath, routeCount });
  const skippedFiles = new Set(
    status.result.entries.filter((entry) => entry.kind === "doc" && unrelatedToDiff({ doc: status.docs.get(entry.file), diffFiles })).map((entry) => entry.file),
  );
  const skipped: SkippedWalkthrough[] = [...skippedFiles].map((file) => ({ file, reason: "no source of this doc is in the diff" }));
  for (const entry of status.result.entries) {
    if (entry.status === "absent" && !skippedFiles.has(entry.file)) {
      skippedFiles.add(entry.file);
      skipped.push({ file: entry.file, reason: absentReason({ changed: entry.changed }) });
    }
  }
  const notFresh = status.result.entries.filter((entry) => entry.status !== "fresh" && !skippedFiles.has(entry.file));
  if (status.index === null || notFresh.length > 0) {
    const named = notFresh.map((entry) => `${entry.file} is ${entry.status}${entry.changed.length === 0 ? "" : ` (changed: ${entry.changed.join(", ")})`}`);
    return { ok: false, code: "walkthroughs-not-fresh", message: `walkthroughs are not all fresh and validated: ${named.join("; ")}` };
  }
  const compiledKeys = resolveStepKeys({
    authoredKeys: [...status.index.docs]
      .sort((left, right) => left.order - right.order)
      .flatMap((entry) => (status.docs.get(entry.file)?.steps ?? []).map((step) => step.key)),
  });
  const keyMappings = [...compiledKeys].filter(([authored, compiled]) => authored !== compiled).map(([authored, compiled]) => ({ authored, compiled }));
  const startedAt = Date.parse(config.startedAt);
  const tests: HandTestFile[] = [];
  const docs: WalkthroughRunDoc[] = [];
  const droppedProfiles = new Set<string>();
  for (const entry of [...status.index.docs].sort((left, right) => left.order - right.order)) {
    if (skippedFiles.has(entry.file)) {
      continue;
    }
    const doc = status.docs.get(entry.file);
    if (doc === undefined || doc.validatedAt === null) {
      return { ok: false, code: "walkthroughs-not-fresh", message: `${entry.file} is not validated` };
    }
    const steps = doc.steps.map((step) => compiledStep({ step, config, compiledKey: compiledKeys.get(step.key) ?? step.key }));
    for (const step of steps) {
      if (step.compiled === "runner") {
        const test = handTestOf({ step, keepMobile: keepMobile === true, keepSlow: keepSlow === true, optInProfiles, docAs: doc.as, docApp: doc.app });
        if (step.profiles.includes("slow-connection") && !test.profiles.includes("slow-connection")) {
          droppedProfiles.add("dropped profile slow-connection (opt-in)");
        }
        tests.push(test);
      }
    }
    docs.push({ ...doc, file: entry.file, state: Date.parse(doc.validatedAt) >= startedAt ? "written" : "reused", steps });
  }
  const declaredPaths = [...(status.brief?.routes ?? []), ...tests.flatMap((test) => test.steps.flatMap((step) => ("open" in step ? [step.open] : [])))];
  const apps = loginAvailabilityOf({ repoPath }).apps;
  const pathApps = appsOfPaths({ entries: tests.map((test) => ({ app: stepAppOf({ apps, app: test.app, as: test.as }), paths: test.steps.flatMap((step) => ("open" in step ? [step.open] : [])) })) });
  return { ok: true, tests, runFile: { walkthroughDir: status.result.dir, targetMode: config.targetMode, docs, ...(skipped.length === 0 ? {} : { skipped }) }, declaredPaths, pathApps, skipped, droppedProfiles: [...droppedProfiles], keyMappings };
}
