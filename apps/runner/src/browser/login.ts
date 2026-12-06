import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";
import type { BrowserProfile, HandStep, LoginOutcome, ReproTarget, SentraLogin, SignedInCheck } from "@sentra/contracts";
import { actionFor } from "../map/compile-plan";
import { readRepoConfig, repoAppsOf, resolveAccountText, withLoginRole } from "../run/repo-config";
import { resolveTargetApp } from "./target-app";
import type { ActiveRunView } from "../run/run-manager";
import { targetPolicyOf } from "./network-policy";
import type { SessionManager } from "./session-manager";
import { countVisibleTargets, resolveUniqueTarget, waitForExpectation } from "./step-targets";

export const LOGIN_FAILED = "login-failed";

const LOGIN_ACTION_TIMEOUT_MS = 10_000;
const LOGIN_NAVIGATION_TIMEOUT_MS = 60_000;
const LOGIN_URL_CHANGE_TIMEOUT_MS = 5_000;
const LOGIN_FORM_GONE_TIMEOUT_MS = 5_000;
const LOGIN_ERROR_CHECK_DELAY_MS = 1_000;
const LOGIN_POLL_INTERVAL_MS = 100;

export interface EnsureLoginParams {
  run: ActiveRunView;
  sessions: SessionManager;
  role: string;
  profile: BrowserProfile;
  baseUrl: string;
  targetInstance: ReproTarget;
}

export type LoginResult = { ok: true; storageStatePath: string } | { ok: false; reason: string };

interface LoginRecord {
  runId: string;
  role: string;
  profileId: string;
  result: Promise<LoginResult>;
}

/** One record per run, target, role and profile; a failure is cached too, so dependents fail fast on the same reason. */
const logins = new Map<string, LoginRecord>();
/** storageState does not depend on the viewport: every profile of a role on one origin shares one sign-in. */
const roleLogins = new Map<string, Promise<LoginResult>>();
const MAX_CONCURRENT_LOGINS = 4;
let runningLogins = 0;
const waitingLogins: Array<() => void> = [];

function loginKey({ run, role, profile, baseUrl }: Pick<EnsureLoginParams, "run" | "role" | "profile" | "baseUrl">): string {
  return `${run.config.runId}|${baseUrl}|${role}|${profile.id}`;
}

function roleLoginKey({ run, role, baseUrl }: Pick<EnsureLoginParams, "run" | "role" | "baseUrl">): string {
  return `${run.config.runId}|${new URL(baseUrl).origin}|${role}`;
}

async function withLoginTurn<T>(task: () => Promise<T>): Promise<T> {
  if (runningLogins >= MAX_CONCURRENT_LOGINS) {
    await new Promise<void>((resolve) => waitingLogins.push(resolve));
  }
  runningLogins += 1;
  try {
    return await task();
  } finally {
    runningLogins -= 1;
    waitingLogins.shift()?.();
  }
}

/** Signs `role` in once per origin and returns the saved storage state; concurrent callers share the attempt. */
export function ensureLogin(params: EnsureLoginParams): Promise<LoginResult> {
  const key = loginKey(params);
  const existing = logins.get(key);
  if (existing !== undefined) {
    return existing.result;
  }
  const roleKey = roleLoginKey(params);
  const shared = roleLogins.get(roleKey);
  const result = shared ?? withLoginTurn(() => performLogin(params)).catch((error: unknown): LoginResult => ({ ok: false, reason: error instanceof Error ? (error.message.split("\n")[0] ?? "login error") : String(error) }));
  roleLogins.set(roleKey, result);
  logins.set(key, { runId: params.run.config.runId, role: params.role, profileId: params.profile.id, result });
  return result;
}

export interface LoginOutcomesParams {
  runId: string;
  /** `role|profileId` pairs of the request; absent lists every login of the run. */
  pairs?: ReadonlySet<string>;
}

/** Settled logins of a run, one entry per role and profile (a failure wins over a success on another target). */
export async function loginOutcomesOf({ runId, pairs }: LoginOutcomesParams): Promise<LoginOutcome[]> {
  const byPair = new Map<string, LoginOutcome>();
  for (const record of logins.values()) {
    const pair = `${record.role}|${record.profileId}`;
    if (record.runId !== runId || (pairs !== undefined && !pairs.has(pair))) {
      continue;
    }
    const result = await record.result;
    const outcome: LoginOutcome = result.ok
      ? { role: record.role, profileId: record.profileId, status: "signed-in" }
      : { role: record.role, profileId: record.profileId, status: "login-failed", code: "login-failed", reason: result.reason };
    if (byPair.get(pair)?.status !== "login-failed") {
      byPair.set(pair, outcome);
    }
  }
  return [...byPair.values()];
}

/** The profile's screen and identity without adverse conditions: logging in is setup, not the scenario under test. */
function loginProfileOf({ profile }: { profile: BrowserProfile }): BrowserProfile {
  return { ...profile, network: { mode: "normal" }, apiRules: [], user: { kind: "normal" }, cpuSlowdownRate: null };
}

interface LoginStepParams {
  page: Page;
  step: HandStep;
  role: string;
  repoPath: string;
}

async function performLoginStep({ page, step, role, repoPath }: LoginStepParams): Promise<string | null> {
  const action = actionFor({ step });
  const deadlineAt = Date.now() + LOGIN_ACTION_TIMEOUT_MS;
  switch (action.kind) {
    case "click":
    case "type": {
      if (action.target.by === "point" || action.target.by === "described") {
        return `${action.instruction}: login steps need a role, label, placeholder, text or testid target`;
      }
      const locator = await resolveUniqueTarget({ page, target: action.target, timeoutMs: LOGIN_ACTION_TIMEOUT_MS, preferEditable: action.kind === "type" });
      if (action.kind === "click") {
        await locator.click({ timeout: LOGIN_ACTION_TIMEOUT_MS });
        break;
      }
      const typed = resolveAccountText({ repoPath, text: withLoginRole({ text: action.text, role }) });
      if (!typed.ok) {
        return typed.reason;
      }
      await locator.fill(typed.text, { timeout: LOGIN_ACTION_TIMEOUT_MS });
      break;
    }
    case "press":
      await page.keyboard.press(action.key);
      break;
    case "check":
      break;
    default:
      return `${action.instruction}: not a login step`;
  }
  if (action.expectation === undefined) {
    return null;
  }
  const verdict = await waitForExpectation({ page, expectation: action.expectation, deadlineAt });
  return verdict.met ? null : `${action.instruction}: ${verdict.reason}`;
}

interface NotUrlCheckParams {
  page: Page;
  substring: string;
  firstStep: HandStep | undefined;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function isLoginErrorVisible(page: Page): Promise<boolean> {
  return page.locator('[role="alert"], [aria-invalid="true"], [class*="error" i]').first().isVisible().catch(() => false);
}

async function notUrlCheckFails({ page, substring, firstStep }: NotUrlCheckParams): Promise<string | null> {
  const urlDeadlineAt = Date.now() + LOGIN_URL_CHANGE_TIMEOUT_MS;
  const errorCheckFromAt = Date.now() + LOGIN_ERROR_CHECK_DELAY_MS;
  while (page.url().includes(substring) && Date.now() < urlDeadlineAt) {
    if (Date.now() >= errorCheckFromAt && (await isLoginErrorVisible(page))) {
      return `signedInCheck: login rejected, error message visible on ${page.url()}`;
    }
    await sleep(LOGIN_POLL_INTERVAL_MS);
  }
  if (page.url().includes(substring)) {
    return `signedInCheck: URL still contains "${substring}" (${page.url()})`;
  }
  const action = firstStep === undefined ? null : actionFor({ step: firstStep });
  if (action !== null && (action.kind === "click" || action.kind === "type") && action.target.by !== "point" && action.target.by !== "described") {
    const formDeadlineAt = Date.now() + LOGIN_FORM_GONE_TIMEOUT_MS;
    let remaining = await countVisibleTargets({ page, target: action.target });
    while (remaining > 0 && Date.now() < formDeadlineAt) {
      await sleep(LOGIN_POLL_INTERVAL_MS);
      remaining = await countVisibleTargets({ page, target: action.target });
    }
    if (remaining > 0) {
      return `signedInCheck: login form still visible (${action.instruction})`;
    }
  }
  return null;
}

interface SignedInCheckParams {
  page: Page;
  check: SignedInCheck;
  firstStep: HandStep | undefined;
}

async function signedInCheckFails({ page, check, firstStep }: SignedInCheckParams): Promise<string | null> {
  if ("notUrl" in check) {
    return notUrlCheckFails({ page, substring: check.notUrl, firstStep });
  }
  const deadlineAt = Date.now() + LOGIN_ACTION_TIMEOUT_MS;
  if ("role" in check) {
    const visible = await page.getByRole(check.role, { name: check.name }).first().waitFor({ state: "visible", timeout: LOGIN_ACTION_TIMEOUT_MS }).then(() => true, () => false);
    return visible ? null : `signedInCheck: no visible ${check.role} "${check.name}"`;
  }
  const expectation = "text" in check ? { kind: "text-visible" as const, text: check.text } : { kind: "url-contains" as const, text: check.url };
  const verdict = await waitForExpectation({ page, expectation, deadlineAt });
  return verdict.met ? null : `signedInCheck: ${verdict.reason}`;
}

interface RunLoginParams extends EnsureLoginParams {
  login: SentraLogin;
}

async function performLogin(params: EnsureLoginParams): Promise<LoginResult> {
  const { run, role } = params;
  const read = readRepoConfig({ repoPath: run.config.repoPath });
  if (read.status !== "ok") {
    return { ok: false, reason: read.status === "missing" ? `${role}: .sentra/config.json is missing` : read.message };
  }
  const target = resolveTargetApp({ apps: repoAppsOf({ config: read.config }), app: undefined, as: role });
  if (!target.ok || target.app.login === null) {
    return { ok: false, reason: target.ok ? `${role}: .sentra/config.json has no login block` : target.reason };
  }
  return runLogin({ ...params, login: target.app.login });
}

async function runLogin({ run, sessions, role, profile, baseUrl, targetInstance, login }: RunLoginParams): Promise<LoginResult> {
  const where = `${role}`;
  const session = await sessions.open({
    runId: run.config.runId,
    attemptId: `login-${role}`,
    executionKey: null,
    targetInstance,
    baseUrl,
    profile: loginProfileOf({ profile }),
    fixture: { declared: false },
    outsideSlots: true,
    ...targetPolicyOf(run.config),
  });
  try {
    const { page } = session;
    try {
      await page.goto(new URL(login.path, baseUrl).href, { timeout: LOGIN_NAVIGATION_TIMEOUT_MS, waitUntil: "load" });
    } catch (error) {
      return { ok: false, reason: `${where}: opening ${login.path} failed: ${error instanceof Error ? (error.message.split("\n")[0] ?? "error") : String(error)}` };
    }
    for (const [index, step] of login.steps.entries()) {
      const failure = await performLoginStep({ page, step, role, repoPath: run.config.repoPath }).catch((error: unknown) => (error instanceof Error ? (error.message.split("\n")[0] ?? "error") : String(error)));
      if (failure !== null) {
        return { ok: false, reason: `${where}: login step ${index + 1} failed: ${failure}` };
      }
    }
    const notSignedIn = await signedInCheckFails({ page, check: login.signedInCheck, firstStep: login.steps[0] });
    if (notSignedIn !== null) {
      return { ok: false, reason: `${where}: ${notSignedIn}` };
    }
    const authDir = join(run.paths.runFolder, "auth");
    await mkdir(authDir, { recursive: true });
    const target = createHash("sha256").update(baseUrl).digest("hex").slice(0, 8);
    const storageStatePath = join(authDir, `${role}-${target}.json`);
    await session.context.storageState({ path: storageStatePath });
    return { ok: true, storageStatePath };
  } finally {
    await sessions.close(session.sessionId).catch(() => undefined);
  }
}
