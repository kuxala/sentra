/**
 * Public surface of the runner for other workspaces (`@sentra/runner/public`). Named re-exports only, no
 * `export *`, so an import by package name never reaches into runner internals.
 */
export { DEFAULT_RUNNER_PORT, startRunnerServer } from "./server";
export type { RunnerServer } from "./server";
export { isOkResponseFor, postCommand } from "./composite/daemon-client";
export type { OkResponse } from "./composite/daemon-client";
export { getBuiltInProfile, listBuiltInProfiles } from "./browser/profiles";
export { contextOptionsFor } from "./browser/pool";
export { applyCompatToPage, compatLaunchFor, verifyCompat } from "./browser/compat/session";
export type { CompatLaunch, CompatSummary, CompatVerification } from "./browser/compat/session";
export { pressKey } from "./browser/compat/input";
export { START_OUTPUT_TAIL_LINES, findFreePort, startCommandProcess, substitutePort, waitForApp } from "./run/app-health";
export type { StartedProcess, StartProcessResult, WaitForAppResult } from "./run/app-health";
export { IS_WINDOWS, fileOpenerCommand, killWindowsTree, pidExists, shutdownSignals } from "./run/platform";
