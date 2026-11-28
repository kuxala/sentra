import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** `apps/api/src/run-folders` -> monorepo root, resolved from this module, never from cwd. */
const MONOREPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

export interface RunFolderConfig {
  /** Absolute path of the repo under test. */
  sentraRepo: string;
  /** `<sentraRepo>/.sentra/runs`. */
  runsRoot: string;
}

export function loadRunFolderConfig({ env }: { env: NodeJS.ProcessEnv }): RunFolderConfig {
  const configured = env.SENTRA_REPO?.trim();
  const sentraRepo = configured ? resolve(configured) : join(MONOREPO_ROOT, ".demo", "app");
  return { sentraRepo, runsRoot: join(sentraRepo, ".sentra", "runs") };
}
