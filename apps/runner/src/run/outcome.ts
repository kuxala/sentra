import type { RunnerError } from "@sentra/contracts";

/** Same shape as a command handler outcome; kept here so `run/` never imports the registry. */
export type Outcome<Result> = { ok: true; result: Result } | { ok: false; error: RunnerError };

export type Failure = { ok: false; error: RunnerError };

export function failure({ code, message }: { code: string; message: string }): Failure {
  return { ok: false, error: { code, message } };
}

export function success<Result>(result: Result): Outcome<Result> {
  return { ok: true, result };
}
