import type { Run } from "@sentra/contracts";

/** Bounded so an unauthenticated caller cannot grow the process without limit. Oldest run is evicted first. */
const MAX_RUNS = 500;

/** In memory until storage is decided. Keep every data access behind this class. */
export class RunRepository {
  private readonly runs = new Map<string, Run>();

  save(run: Run): void {
    if (!this.runs.has(run.id) && this.runs.size >= MAX_RUNS) {
      const oldest = this.runs.keys().next().value;
      if (oldest !== undefined) {
        this.runs.delete(oldest);
      }
    }
    this.runs.set(run.id, run);
  }

  findById(id: string): Run | undefined {
    return this.runs.get(id);
  }
}
