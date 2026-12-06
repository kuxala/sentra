import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DiffCoverageSchema } from "@sentra/contracts";
import type { DiffCoverage } from "@sentra/contracts";
import { readRepoConfig, repoAppsOf } from "../run/repo-config";
import type { RunSummary } from "./summary";

export interface AppResult {
  app: string;
  appUrl: string;
  passed: number;
  total: number;
}

/** Pass counts per target app of a multi-app config, default app first; empty for a single-app config. */
export function appResultsOf({ summary }: { summary: RunSummary }): AppResult[] {
  const config = summary.model.record.config;
  const read = readRepoConfig({ repoPath: config.repoPath });
  if (read.status !== "ok") {
    return [];
  }
  const apps = repoAppsOf({ config: read.config });
  if (!apps.multi) {
    return [];
  }
  const appByKey = new Map(summary.planExecutions.map((execution) => [execution.executionKey, execution.app ?? apps.defaultApp]));
  return apps.apps
    .map((app) => {
      const own = summary.executions.filter((execution) => (appByKey.get(execution.executionKey) ?? apps.defaultApp) === app.key);
      return { app: app.key, appUrl: app.isDefault ? config.appUrl : (app.appUrl ?? config.appUrl), passed: own.filter((execution) => execution.status === "PASS").length, total: own.length };
    })
    .sort((left, right) => Number(right.app === apps.defaultApp) - Number(left.app === apps.defaultApp));
}

/** App key of each execution of a multi-app run (`app` or the default app); empty for a single-app config. */
export function executionAppsOf({ summary }: { summary: RunSummary }): Map<string, string> {
  const read = readRepoConfig({ repoPath: summary.model.record.config.repoPath });
  if (read.status !== "ok") {
    return new Map();
  }
  const apps = repoAppsOf({ config: read.config });
  return apps.multi ? new Map(summary.planExecutions.map((execution) => [execution.executionKey, execution.app ?? apps.defaultApp])) : new Map();
}

/** `diff-coverage.json` of the run, or null outside diff scope. */
export function diffCoverageOf({ summary }: { summary: RunSummary }): DiffCoverage | null {
  const path = join(summary.model.paths.runFolder, "diff-coverage.json");
  if (!existsSync(path)) {
    return null;
  }
  const parsed = DiffCoverageSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  return parsed.success ? parsed.data : null;
}

export function coverageText({ coverage }: { coverage: DiffCoverage }): string {
  return `${coverage.covered}/${coverage.total} changed controls touched by a step`;
}
