import { readFile } from "node:fs/promises";
import { ScenarioPlanSchema } from "@sentra/contracts";
import type { BrowserProfile, LoginOutcome, PlanExecution, PrewarmTiming } from "@sentra/contracts";
import { ensureLogin, loginOutcomesOf } from "../browser/login";
import { appBaseUrlFor } from "../browser/target-app";
import type { SessionManager } from "../browser/session-manager";
import { recordPrewarm } from "../run/run-folder";
import type { RunManager } from "../run/run-manager";
import type { CommandHandler } from "./registry";

const WARM_UP_CAP_MS = 10_000;
const MODULE_SCRIPT = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/gi;

export interface RunPrewarmHandlerDeps {
  runs: RunManager;
  sessions: SessionManager;
}

interface LoginPair {
  role: string;
  profile: BrowserProfile;
  app: string | undefined;
}

interface WarmTarget {
  app: string | undefined;
  path: string;
}

interface WarmPathParams {
  baseUrl: string;
  path: string;
  signal: AbortSignal;
}

function loginPairsOf({ executions }: { executions: PlanExecution[] }): LoginPair[] {
  const pairs = new Map<string, LoginPair>();
  for (const execution of executions) {
    if (execution.as !== undefined && execution.support.status === "supported") {
      pairs.set(`${execution.as}|${execution.profile.id}`, { role: execution.as, profile: execution.profile, app: execution.app });
    }
  }
  return [...pairs.values()].sort((left, right) => Number(left.profile.screen.input === "touch") - Number(right.profile.screen.input === "touch"));
}

function openPathsOf({ executions }: { executions: PlanExecution[] }): WarmTarget[] {
  const targets = new Map<string, WarmTarget>();
  for (const execution of executions) {
    if (execution.support.status !== "supported") {
      continue;
    }
    for (const action of execution.actions) {
      if (action.kind === "open") {
        targets.set(`${execution.app ?? ""}|${action.path}`, { app: execution.app, path: action.path });
      }
    }
  }
  return [...targets.values()];
}

async function warmPath({ baseUrl, path, signal }: WarmPathParams): Promise<void> {
  const origin = new URL(baseUrl).origin;
  const page = new URL(path, baseUrl);
  if (page.origin !== origin) {
    return;
  }
  const html = await (await fetch(page, { signal })).text();
  const scripts = [...html.matchAll(MODULE_SCRIPT)].map((match) => new URL(match[1] ?? "", page)).filter((url) => url.origin === origin);
  await Promise.all(scripts.map(async (url) => (await fetch(url, { signal })).arrayBuffer()));
}

async function timed(task: Promise<unknown>): Promise<number> {
  const startedAt = Date.now();
  await task;
  return Date.now() - startedAt;
}

export function createRunPrewarmHandler({ runs, sessions }: RunPrewarmHandlerDeps): CommandHandler<"run prewarm"> {
  return async (request) => {
    const admission = runs.admitWork({ runId: request.runId });
    if (!admission.ok) return admission;
    const run = runs.activeRunView({ runId: request.runId });
    if (run === null) return { ok: false, error: { code: "run-not-available", message: `Run ${request.runId} is not active` } };
    const parsed = ScenarioPlanSchema.safeParse(JSON.parse(await readFile(run.paths.planJson, "utf8").catch(() => "null")));
    if (!parsed.success) return { ok: false, error: { code: "plan-not-available", message: "run prewarm needs a compiled plan.json" } };
    const { executions } = parsed.data;
    const baseUrlOf = (app: string | undefined): string | null => {
      const target = appBaseUrlFor({ run, app, targetInstance: "dev", baseUrl: run.config.appUrl });
      return target.ok ? target.baseUrl : null;
    };
    const pairs = loginPairsOf({ executions }).filter((pair) => baseUrlOf(pair.app) !== null);
    const targets = openPathsOf({ executions });
    const paths = targets.map((target) => target.path);
    const startedAt = Date.now();
    const signal = AbortSignal.timeout(WARM_UP_CAP_MS);
    const warmup = Promise.race([
      Promise.allSettled(targets.flatMap((target) => {
        const baseUrl = baseUrlOf(target.app);
        return baseUrl === null ? [] : [warmPath({ baseUrl, path: target.path, signal })];
      })),
      new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true })),
    ]);
    const logins = Promise.all(pairs.map((pair) => ensureLogin({ run, sessions, role: pair.role, profile: pair.profile, baseUrl: baseUrlOf(pair.app) ?? run.config.appUrl, targetInstance: "dev" })));
    const [loginMs, warmupMs] = await Promise.all([timed(logins), timed(warmup)]);
    const timing: PrewarmTiming = { loginMs, warmupMs, wallMs: Date.now() - startedAt, logins: new Set(pairs.map((pair) => pair.role)).size, routes: paths.length };
    recordPrewarm({ paths: run.paths, timing });
    const outcomes: LoginOutcome[] = await loginOutcomesOf({ runId: request.runId, pairs: new Set(pairs.map((pair) => `${pair.role}|${pair.profile.id}`)) });
    return { ok: true, result: { timing, logins: outcomes, warmedPaths: paths } };
  };
}
