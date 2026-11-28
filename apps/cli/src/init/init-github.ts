import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliConfigSchema } from "@sentra/contracts";
import type { PackageManager } from "@sentra/contracts";
import { detectApp } from "../detect/detect-app";
import { PACKAGE_VERSION } from "../version";
import { renderSentraWorkflow } from "./workflow-template";

/** Forward slashes for messages, so the printed path is the same on Windows. */
const WORKFLOW_DISPLAY_PATH = ".github/workflows/sentra.yml";

export interface InitGithubParams {
  repoPath: string;
  force: boolean;
}

export type InitGithubResult =
  | { kind: "written"; path: string }
  | { kind: "exists"; path: string }
  | { kind: "failed"; reason: string };

interface PackageManagerDetection {
  packageManager: PackageManager;
  warning: string | null;
}

function detectPackageManager(repoPath: string): PackageManagerDetection {
  const detection = detectApp({ repoPath, config: CliConfigSchema.parse({}) });
  if (detection.kind === "detected") {
    return { packageManager: detection.app.packageManager, warning: null };
  }
  return {
    packageManager: "npm",
    warning: `could not detect the app (${detection.reason}); the workflow installs with npm`,
  };
}

const NEXT_STEPS: readonly string[] = [
  `Wrote ${WORKFLOW_DISPLAY_PATH}`,
  "Next: review it, commit it, and push it to your default branch.",
  "Open a pull request: Sentra comments on it after each push.",
  'Comment "@sentra test" on a pull request to run it on demand (after the file is on the default branch).',
  "Optional: add sentra.config.json and tests in sentra-tests/ (see the README).",
  "Data: when the AI is on, text from the tested pages and the details of failed checks are sent to Sentra Cloud and to the AI provider (DeepSeek) to write checks and descriptions. Source code is not sent. Screenshots are uploaded to Sentra Cloud for the hosted dashboard and the replay, and they are deleted with the run.",
];

/**
 * Write `.github/workflows/sentra.yml` into the user's repository. Writes nothing else,
 * never runs git and never commits.
 */
export function runInitGithub({ repoPath, force }: InitGithubParams): InitGithubResult {
  if (!existsSync(join(repoPath, ".git"))) {
    return { kind: "failed", reason: "run this in the root of a git repository" };
  }

  const workflowPath = join(repoPath, ".github", "workflows", "sentra.yml");
  if (existsSync(workflowPath) && !force) {
    console.log(
      `${WORKFLOW_DISPLAY_PATH} already exists; left it unchanged (pass --force to replace it).`,
    );
    return { kind: "exists", path: workflowPath };
  }

  const detection = detectPackageManager(repoPath);
  if (detection.warning !== null) {
    console.warn(`Warning: ${detection.warning}.`);
  }

  const yaml = renderSentraWorkflow({
    packageManager: detection.packageManager,
    cliVersion: PACKAGE_VERSION,
  });
  mkdirSync(join(repoPath, ".github", "workflows"), { recursive: true });
  writeFileSync(workflowPath, yaml, "utf8");

  for (const line of NEXT_STEPS) console.log(line);
  return { kind: "written", path: workflowPath };
}
