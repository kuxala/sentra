import type { CommandHandler } from "./registry";

/** Stub until P5 fills it: cache state per artifact plus the local server state. */
export function createModelStatusHandler(): CommandHandler<"model status"> {
  return async () => ({
    ok: false,
    error: { code: "not-implemented", message: "model status is not implemented yet" },
  });
}

/** Stub until P5 fills it: verify size and SHA-256 against the manifest, then copy into the cache. */
export function createModelImportHandler(): CommandHandler<"model import"> {
  return async () => ({
    ok: false,
    error: { code: "not-implemented", message: "model import is not implemented yet" },
  });
}
