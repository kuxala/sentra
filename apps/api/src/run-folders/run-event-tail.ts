import { RunEventSchema, StepLogEntrySchema } from "@sentra/contracts";
import type { RunEvent, RunListItem } from "@sentra/contracts";
import type { RunFolderRepository } from "./run-folder.repository";
import { toRunListItem } from "./run-list-item";

export interface RunEventTailParams {
  repository: RunFolderRepository;
  runId: string;
  /** Last `seq` the client already has (`Last-Event-ID`); only later lines are returned. */
  afterSeq: number | null;
}

export interface TailPoll {
  events: RunEvent[];
  /** Set on the first poll and whenever `run.json` content changed since the previous poll. */
  runItem: RunListItem | null;
}

/** Incremental reader of `steps.jsonl` plus change detection on `run.json`. One instance per SSE client. */
export class RunEventTail {
  private readonly repository: RunFolderRepository;
  private readonly runId: string;
  private readonly afterSeq: number | null;
  private byteOffset = 0;
  private nextSeq = 0;
  private lastRunItemJson: string | null = null;

  constructor({ repository, runId, afterSeq }: RunEventTailParams) {
    this.repository = repository;
    this.runId = runId;
    this.afterSeq = afterSeq;
  }

  async poll(): Promise<TailPoll> {
    const chunk = await this.repository.readStepsSince({ runId: this.runId, byteOffset: this.byteOffset });
    this.byteOffset = chunk.nextByteOffset;
    const events: RunEvent[] = [];
    for (const line of chunk.lines) {
      const seq = this.nextSeq;
      this.nextSeq += 1;
      if (this.afterSeq !== null && seq <= this.afterSeq) {
        continue;
      }
      if (line.trim() === "") {
        continue;
      }
      const event = this.parseLine({ line, seq });
      if (event !== null) {
        events.push(event);
      }
    }
    return { events, runItem: await this.pollRunItem() };
  }

  private parseLine({ line, seq }: { line: string; seq: number }): RunEvent | null {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      console.warn(`[run-folders] ${this.runId} steps.jsonl line ${seq}: invalid JSON, skipped`);
      return null;
    }
    const entry = StepLogEntrySchema.safeParse(raw);
    if (!entry.success) {
      console.warn(`[run-folders] ${this.runId} steps.jsonl line ${seq}: ${entry.error.issues[0]?.message ?? "invalid"}, skipped`);
      return null;
    }
    return RunEventSchema.parse({ seq, entry: entry.data });
  }

  private async pollRunItem(): Promise<RunListItem | null> {
    const record = await this.repository.readRecord({ runId: this.runId });
    if (record === null) {
      return null;
    }
    const item = toRunListItem({ record });
    const json = JSON.stringify(item);
    if (json === this.lastRunItemJson) {
      return null;
    }
    this.lastRunItemJson = json;
    return item;
  }
}
