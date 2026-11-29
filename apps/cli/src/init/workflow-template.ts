import type { PackageManager } from "@sentra/contracts";

/**
 * npm name the generated workflow runs. Open item 4 keeps the name in exactly two places:
 * this constant and `apps/cli/package.json`.
 */
export const CLI_PACKAGE_NAME = "sentra-qa";

export interface RenderSentraWorkflowParams {
  packageManager: PackageManager;
  cliVersion: string;
}

/** Steps that need a checked-out repository; the gate decides for comment events. */
const CHECKED_OUT_CONDITION =
  "github.event_name == 'pull_request' || steps.gate.outputs.run == 'true'";

type SupportedCache = Exclude<PackageManager, "bun">;

/** `setup-node` caches npm, pnpm and yarn only; bun installs through npm below. */
function cacheFor(packageManager: PackageManager): SupportedCache {
  return packageManager === "bun" ? "npm" : packageManager;
}

function corepackStep(packageManager: PackageManager): string {
  if (packageManager !== "pnpm" && packageManager !== "yarn") return "";
  return `      - name: Enable corepack
        if: ${CHECKED_OUT_CONDITION}
        run: corepack enable
`;
}

function installCommandLines(packageManager: PackageManager): string {
  switch (packageManager) {
    case "npm":
      return "          npm ci";
    case "pnpm":
      return "          pnpm install --frozen-lockfile";
    case "yarn":
      return "          yarn install --frozen-lockfile";
    case "bun":
      return "          # bun is not supported by sentra init yet; install with npm.\n          npm ci";
  }
}

function installStep(packageManager: PackageManager): string {
  return `      - name: Install dependencies
        if: ${CHECKED_OUT_CONDITION}
        run: |
${installCommandLines(packageManager)}
`;
}

/** Render the workflow `init github` writes into the user's repository. */
export function renderSentraWorkflow({
  packageManager,
  cliVersion,
}: RenderSentraWorkflowParams): string {
  return `# Written by Sentra. Review this file, then commit it.
# @sentra comments work only after this file is on your default branch.
# When the AI is on, page text may be sent to Sentra's AI provider (see the README).

name: Sentra

on:
  pull_request:
    types: [opened, synchronize, reopened]
  issue_comment:
    types: [created]

permissions:
  contents: read
  pull-requests: write
  issues: write
  id-token: write

concurrency:
  group: sentra-\${{ github.event.pull_request.number || github.event.issue.number }}
  cancel-in-progress: \${{ github.event_name == 'pull_request' }}

jobs:
  sentra:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    if: >-
      (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository) ||
      (github.event_name == 'issue_comment' && github.event.issue.pull_request && contains(github.event.comment.body, '@sentra'))
    steps:
      - name: Set up Node 22
        uses: actions/setup-node@v4
        with:
          node-version: '22'
      # Runs before checkout, so an untrusted comment reaches no repository code first.
      - name: Gate the comment command
        id: gate
        if: github.event_name == 'issue_comment'
        env:
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: npx --yes ${CLI_PACKAGE_NAME}@${cliVersion} gate
      - name: Check out the pull request
        if: ${CHECKED_OUT_CONDITION}
        uses: actions/checkout@v4
        with:
          ref: \${{ github.event_name == 'issue_comment' && steps.gate.outputs.head_sha || '' }}
      - name: Set up Node 22 with the package cache
        if: ${CHECKED_OUT_CONDITION}
        uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: ${cacheFor(packageManager)}
${corepackStep(packageManager)}${installStep(packageManager)}      - name: Install replay and report encoders
        if: ${CHECKED_OUT_CONDITION}
        run: |
          sudo apt-get update
          sudo apt-get install --yes --no-install-recommends ffmpeg webp
      - name: Run Sentra
        if: ${CHECKED_OUT_CONDITION}
        env:
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: npx --yes ${CLI_PACKAGE_NAME}@${cliVersion} ci
`;
}
