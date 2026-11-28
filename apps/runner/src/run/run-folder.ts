import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Every path of a run, derived from the repository under test and the run id. Naming follows `index.md`. */
export interface RunPaths {
  repoPath: string;
  runId: string;
  sentraDir: string;
  lockFile: string;
  runFolder: string;
  reportDir: string;
  runJson: string;
  planJson: string;
  planMd: string;
  routesJson: string;
  triageJson: string;
  baselineJson: string;
  resourcesJson: string;
  capacityJson: string;
  stepsJsonl: string;
  metricsJson: string;
  mapDir: string;
  functionalDir: string;
  chaosDir: string;
  visualDir: string;
  bugsDir: string;
  reproDir: string;
  verifyDir: string;
  /** Resolved frozen profiles and their capability assessment for this run (written by `run init`). */
  profilesJson: string;
  /** Per-file source hashes behind `config.sourceFingerprint`, so drift can name changed paths. */
  sourceManifestJson: string;
  /** Admission reductions and other scheduler evidence, one JSON object per line. */
  admissionEventsJsonl: string;
  /** Final condition events of every closed execution (P4), one `ConditionEvent` per line. `steps.jsonl` entries reference their ids. */
  conditionsJsonl: string;
}

export interface RunPathsParams {
  repoPath: string;
  runId: string;
}

export function sentraDirOf({ repoPath }: { repoPath: string }): string {
  return join(repoPath, ".sentra");
}

export function lockFileOf({ repoPath }: { repoPath: string }): string {
  return join(sentraDirOf({ repoPath }), "run.lock");
}

export function runsDirOf({ repoPath }: { repoPath: string }): string {
  return join(sentraDirOf({ repoPath }), "runs");
}

/** A run id is a folder name under `.sentra/runs`; a separator or `..` would escape the run tree. */
export function isSafeRunId(runId: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(runId) && !runId.includes("..");
}

export function runPathsFor({ repoPath, runId }: RunPathsParams): RunPaths {
  if (!isSafeRunId(runId)) {
    throw new Error(`unsafe run id ${JSON.stringify(runId)}: run ids are safe folder names`);
  }
  const sentraDir = sentraDirOf({ repoPath });
  const runFolder = join(runsDirOf({ repoPath }), runId);
  return {
    repoPath,
    runId,
    sentraDir,
    lockFile: lockFileOf({ repoPath }),
    runFolder,
    reportDir: join(sentraDir, "reports", runId),
    runJson: join(runFolder, "run.json"),
    planJson: join(runFolder, "plan.json"),
    planMd: join(runFolder, "plan.md"),
    routesJson: join(runFolder, "routes.json"),
    triageJson: join(runFolder, "triage.json"),
    baselineJson: join(runFolder, "baseline.json"),
    resourcesJson: join(runFolder, "resources.json"),
    capacityJson: join(runFolder, "capacity.json"),
    stepsJsonl: join(runFolder, "steps.jsonl"),
    metricsJson: join(runFolder, "metrics.json"),
    mapDir: join(runFolder, "map"),
    functionalDir: join(runFolder, "FN"),
    chaosDir: join(runFolder, "CH"),
    visualDir: join(runFolder, "VS"),
    bugsDir: join(runFolder, "bugs"),
    reproDir: join(runFolder, "repro"),
    verifyDir: join(runFolder, "verify"),
    profilesJson: join(runFolder, "profiles.json"),
    sourceManifestJson: join(runFolder, "source-manifest.json"),
    admissionEventsJsonl: join(runFolder, "admission-events.jsonl"),
    conditionsJsonl: join(runFolder, "conditions.jsonl"),
  };
}

/** Directories of the run tree. Files are written by the phase that owns them. */
export function createRunFolderTree({ paths }: { paths: RunPaths }): void {
  const directories = [
    paths.runFolder,
    paths.mapDir,
    paths.functionalDir,
    paths.chaosDir,
    paths.visualDir,
    paths.bugsDir,
    paths.reproDir,
    paths.verifyDir,
    paths.reportDir,
  ];
  for (const directory of directories) {
    mkdirSync(directory, { recursive: true });
  }
}

/** Write-then-rename so a reader (or a crash) never sees a half-written JSON file. */
export function writeJsonAtomic({ path, value }: { path: string; value: unknown }): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}

export function readJsonFile({ path }: { path: string }): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** `<YYYY-MM-DD>-<name>` in the developer's local day. */
export function runIdFor({ name, date }: { name: string; date: Date }): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${name}`;
}

/** Run names become folder names: no separators, no dots-only, bounded length. */
export function isSafeRunName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && !name.includes("..");
}
