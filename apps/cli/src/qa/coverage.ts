import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CoverageSummarySchema, RouteMapSchema, ScenarioPlanSchema } from "@sentra/contracts";
import type { CoverageSummary, FindingRow, ScenarioPlan } from "@sentra/contracts";
import { parseFindingsMarkdown } from "@sentra/api/public";

/**
 * Route and scenario coverage of one run folder, for `@sentra what did you test?` and the
 * upload. Coverage is planned-and-executed only: a route counts when an execution with a
 * PASS or FAIL findings row links to it. Crawl visits never count.
 */

export interface BuildCoverageInput {
  runFolder: string;
}

export interface WriteCoverageInput {
  runFolder: string;
  outputPath: string;
}

interface ReadJsonInput {
  path: string;
}

const FINDINGS_FOLDERS = ["FN", "CH", "VS"] as const;

function emptyCoverage(): CoverageSummary {
  return CoverageSummarySchema.parse({
    testedRoutes: [],
    untestedRoutes: [],
    testedScenarioIds: [],
    discoveryTruncated: false,
  });
}

function readJson({ path }: ReadJsonInput): unknown | null {
  if (!existsSync(path)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}

function readPlan({ runFolder }: BuildCoverageInput): ScenarioPlan | null {
  const raw = readJson({ path: join(runFolder, "plan.json") });
  if (raw === null) {
    return null;
  }
  const parsed = ScenarioPlanSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function readFindings({ runFolder }: BuildCoverageInput): FindingRow[] {
  const rows: FindingRow[] = [];
  for (const folder of FINDINGS_FOLDERS) {
    const path = join(runFolder, folder, "findings.md");
    if (!existsSync(path)) {
      continue;
    }
    const parsed = parseFindingsMarkdown({ text: readFileSync(path, "utf8") });
    if (parsed.status === "ok") {
      rows.push(...parsed.value);
    }
  }
  return rows;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/** Route and scenario coverage of a run folder. Missing routes or plan: an empty summary. */
export function buildCoverage({ runFolder }: BuildCoverageInput): CoverageSummary {
  const rawRoutes = readJson({ path: join(runFolder, "routes.json") });
  if (rawRoutes === null) {
    return emptyCoverage();
  }
  const routes = RouteMapSchema.safeParse(rawRoutes);
  const plan = readPlan({ runFolder });
  if (!routes.success || plan === null) {
    return emptyCoverage();
  }

  const coveredKeys = new Set(
    readFindings({ runFolder })
      .filter((row) => row.status === "PASS" || row.status === "FAIL")
      .map((row) => row.scenarioKey),
  );
  const coveredExecutions = plan.executions.filter((execution) => coveredKeys.has(execution.executionKey));
  const testedRouteIds = new Set(coveredExecutions.flatMap((execution) => execution.routeIds));

  return CoverageSummarySchema.parse({
    testedRoutes: unique(
      routes.data.routes.filter((route) => testedRouteIds.has(route.id)).map((route) => route.pathPattern),
    ),
    untestedRoutes: unique(
      routes.data.routes.filter((route) => !testedRouteIds.has(route.id)).map((route) => route.pathPattern),
    ),
    testedScenarioIds: unique(coveredExecutions.map((execution) => execution.scenarioId)),
    discoveryTruncated: routes.data.discoveryLimits.truncated,
  });
}

/** Write `coverage.json` and return what was written. */
export function writeCoverage({ runFolder, outputPath }: WriteCoverageInput): CoverageSummary {
  const coverage = buildCoverage({ runFolder });
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(coverage, null, 2)}\n`, "utf8");
  return coverage;
}
