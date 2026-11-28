import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { ConditionEventSchema, StepLogEntrySchema } from "@sentra/contracts";
import type { ConditionEvent, StepLogEntry } from "@sentra/contracts";

/**
 * Appends to JSONL files from the single daemon. Appends to one path are chained, so parallel executions can
 * never interleave or overwrite a line; each line is one `appendFile` call of a complete JSON object.
 */
const queues = new Map<string, Promise<void>>();

async function appendLine({ path, line }: { path: string; line: string }): Promise<void> {
  const previous = queues.get(path) ?? Promise.resolve();
  const next = previous.then(async () => {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, `${line}\n`, { encoding: "utf8", flag: "a" });
  });
  // The chain continues after a failed append; the caller still sees the failure.
  queues.set(
    path,
    next.catch(() => undefined),
  );
  await next;
}

export interface AppendStepLogParams {
  /** `RunPaths.stepsJsonl`. */
  path: string;
  entry: StepLogEntry;
}

/** Validates the entry against the contract, then appends exactly one line. Throws on an invalid entry. */
export async function appendStepLogEntry({ path, entry }: AppendStepLogParams): Promise<void> {
  const valid = StepLogEntrySchema.parse(entry);
  await appendLine({ path, line: JSON.stringify(valid) });
}

export interface ReadStepLogParams {
  path: string;
}

/** Parses every line of a `steps.jsonl` with the contract. A missing file is an empty log. */
export async function readStepLog({ path }: ReadStepLogParams): Promise<StepLogEntry[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => StepLogEntrySchema.parse(JSON.parse(line)));
}

export interface AppendConditionEventsParams {
  /** `RunPaths.conditionsJsonl`. */
  path: string;
  events: ConditionEvent[];
}

/** Final state of every condition event of one closed execution, one contract-validated line each. */
export async function appendConditionEvents({ path, events }: AppendConditionEventsParams): Promise<void> {
  for (const event of events) {
    await appendLine({ path, line: JSON.stringify(ConditionEventSchema.parse(event)) });
  }
}

export interface ReadConditionEventsParams {
  path: string;
}

export async function readConditionEvents({ path }: ReadConditionEventsParams): Promise<ConditionEvent[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => ConditionEventSchema.parse(JSON.parse(line)));
}
