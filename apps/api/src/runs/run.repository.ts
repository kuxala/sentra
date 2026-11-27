import type { Run } from "@sentra/contracts";

/** In memory until storage is decided. Keep every data access behind this class. */
export class RunRepository {
  private readonly runs = new Map<string, Run>();

  save(run: Run): void {
    this.runs.set(run.id, run);
  }

  findById(id: string): Run | undefined {
    return this.runs.get(id);
  }
}
