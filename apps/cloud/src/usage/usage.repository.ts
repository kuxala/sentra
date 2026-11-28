import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AccountPlanAssignmentsSchema, UsageCounterSchema } from "@sentra/contracts";
import type { AccountPlanAssignments, UsageCounter, UsagePeriod } from "@sentra/contracts";

const OWNER_ID_PATTERN = /^[0-9]+$/;
const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface UsageRepositoryParams {
  dataDir: string;
}

export interface ReadCounterParams {
  ownerId: string;
  period: UsagePeriod;
}

export interface WriteCounterParams {
  counter: UsageCounter;
}

/** Disk layout: `<dataDir>/usage/<ownerId>/<YYYY-MM>.json` and `<dataDir>/accounts.json`. */
export class UsageRepository {
  private readonly dataDir: string;
  private readonly loggedProblems = new Set<string>();

  constructor({ dataDir }: UsageRepositoryParams) {
    this.dataDir = dataDir;
  }

  readCounter({ ownerId, period }: ReadCounterParams): UsageCounter | null {
    this.assertOwnerId({ ownerId });
    this.assertPeriod({ period });
    const path = this.counterPath({ ownerId, period });
    const text = this.readText({ path });
    if (text === null) return null;

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      this.logSkip({ path, reason: `invalid JSON: ${messageOf(error)}` });
      return null;
    }
    const parsed = UsageCounterSchema.safeParse(json);
    if (!parsed.success) {
      this.logSkip({ path, reason: `invalid usage counter: ${parsed.error.issues.map((issue) => issue.message).join("; ")}` });
      return null;
    }
    return parsed.data;
  }

  /** Write-then-rename so a reader never sees a half-written counter. */
  writeCounter({ counter }: WriteCounterParams): void {
    this.assertOwnerId({ ownerId: counter.ownerId });
    this.assertPeriod({ period: counter.period });
    const path = this.counterPath({ ownerId: counter.ownerId, period: counter.period });
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(counter, null, 2)}\n`, "utf8");
    renameSync(temporary, path);
  }

  /** Missing `accounts.json` means nobody has an assigned plan, so every owner is on free. */
  readPlanAssignments(): AccountPlanAssignments {
    const path = join(this.dataDir, "accounts.json");
    const text = this.readText({ path });
    if (text === null) return {};

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      this.logSkip({ path, reason: `invalid JSON: ${messageOf(error)}` });
      return {};
    }
    const parsed = AccountPlanAssignmentsSchema.safeParse(json);
    if (!parsed.success) {
      this.logSkip({ path, reason: `invalid plan assignments: ${parsed.error.issues.map((issue) => issue.message).join("; ")}` });
      return {};
    }
    return parsed.data;
  }

  private counterPath({ ownerId, period }: ReadCounterParams): string {
    return join(this.dataDir, "usage", ownerId, `${period}.json`);
  }

  private readText({ path }: { path: string }): string | null {
    try {
      return readFileSync(path, "utf8");
    } catch (error) {
      if (!isMissingFile(error)) {
        this.logSkip({ path, reason: `unreadable: ${messageOf(error)}` });
      }
      return null;
    }
  }

  /** Log each distinct problem once so repeated reads do not flood the console. */
  private logSkip({ path, reason }: { path: string; reason: string }): void {
    const key = `${path}|${reason}`;
    if (this.loggedProblems.has(key)) return;
    this.loggedProblems.add(key);
    console.warn(`[usage] skipped ${path}: ${reason}`);
  }

  private assertOwnerId({ ownerId }: { ownerId: string }): void {
    if (!OWNER_ID_PATTERN.test(ownerId)) {
      throw new Error("usage ownerId must be a numeric GitHub id");
    }
  }

  private assertPeriod({ period }: { period: string }): void {
    if (!PERIOD_PATTERN.test(period)) {
      throw new Error("usage period must be YYYY-MM");
    }
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
