import type { CommandHandler } from "./registry";

/** Stub until P4 fills it: the runner replays every required key on both verify targets itself. */
export function createVerifyReplayHandler(): CommandHandler<"verify replay"> {
  return async () => ({
    ok: false,
    error: { code: "not-implemented", message: "verify replay is not implemented yet" },
  });
}
