import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { FindingStatus } from "@sentra/contracts";
import { cell, existingRows } from "../visual/run-visual";

/** `findings.md` of the functional and chaos agents, written by `scenario run` from its own outcomes (no model transcription). */
export type ScenarioFindingsAgent = "functional" | "chaos";

export interface ScenarioFindingRow {
  executionKey: string;
  status: FindingStatus;
  observed: string;
  /** Screenshot paths relative to the run folder. */
  evidence: string[];
}

export interface WriteScenarioFindingsParams {
  findingsPath: string;
  agent: ScenarioFindingsAgent;
  rows: ScenarioFindingRow[];
  /** Plan order of this agent's execution keys, used to order rows. */
  planKeys: string[];
}

const TITLE: Record<ScenarioFindingsAgent, string> = { functional: "Functional findings", chaos: "Chaos findings" };

/**
 * One row per execution key. A key re-run on the dev target replaces its row; rows of keys not re-run are kept.
 * Same table shape as `VS/findings.md`; written via rename so a reader never sees a half-written file.
 */
export function writeScenarioFindings({ findingsPath, agent, rows, planKeys }: WriteScenarioFindingsParams): void {
  const lines = existingRows({ findingsPath });
  for (const row of rows) {
    const evidence = row.evidence.length === 0 ? "-" : row.evidence.join(", ");
    lines.set(row.executionKey, `| ${row.executionKey} | ${row.status} | ${cell({ value: row.observed })} | ${cell({ value: evidence })} |`);
  }
  const order = (key: string): number => {
    const index = planKeys.indexOf(key);
    return index < 0 ? planKeys.length : index;
  };
  const sorted = [...lines.entries()].sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0]));
  const text = [
    `# ${TITLE[agent]}`,
    "",
    "Written by `sentra-runner scenario run` from the outcomes of typed plan executions (no model). Evidence is the last screenshot of the latest dev attempt.",
    "",
    "## Results",
    "",
    "| ID | Status | Observed | Evidence |",
    "| --- | --- | --- | --- |",
    ...sorted.map(([, line]) => line),
    "",
  ].join("\n");
  mkdirSync(dirname(findingsPath), { recursive: true });
  const temporary = `${findingsPath}.${process.pid}.tmp`;
  writeFileSync(temporary, text, "utf8");
  renameSync(temporary, findingsPath);
}
