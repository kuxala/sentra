import { randomUUID } from "node:crypto";
import type { Run, RunInput } from "@sentra/contracts";
import type { RunRepository } from "./run.repository";

export class RunService {
  constructor(private readonly repository: RunRepository) {}

  create(input: RunInput): Run {
    const run: Run = { id: randomUUID(), input };
    this.repository.save(run);
    return run;
  }

  get(id: string): Run | undefined {
    return this.repository.findById(id);
  }
}
