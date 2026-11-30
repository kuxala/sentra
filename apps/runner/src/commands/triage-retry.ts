import type { CommandHandler } from "./registry";

/** Stub until P5 fills it: one fresh retry per FAIL with the same engine, profile, setup, triggers and seed. */
export function createTriageRetryHandler(): CommandHandler<"triage retry"> {
  return async () => ({
    ok: false,
    error: { code: "not-implemented", message: "triage retry is not implemented yet" },
  });
}
