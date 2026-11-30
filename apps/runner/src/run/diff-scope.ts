import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { DiffSummarySchema } from "@sentra/contracts";
import type { DiffScope, DiffScopeRequest, DiffSummary, DiffTouchedArea } from "@sentra/contracts";
import { git } from "./repo";
import { writeJsonAtomic } from "./run-folder";

const execFileAsync = promisify(execFile);
const MAX_PATCH_CHARS = 400 * 1024;
const SENTRA_PATH_PREFIX = ".sentra/";

const AREA_PATH_PATTERNS: Record<DiffTouchedArea, RegExp> = {
  forms: /(^|[/._-])(forms?|checkout|signup|register|settings)([/._-]|$)/i,
  payments: /(pay|payment|billing|invoice|checkout|stripe|paddle|order|subscription)/i,
  auth: /(^|[/._-])(auth|login|logout|signin|sign-in|signup|session|password|oauth|token)([/._-]|$)/i,
};

const AREA_LINE_PATTERNS: Record<DiffTouchedArea, RegExp> = {
  forms: /(<form\b|useForm\b|onSubmit\b|handleSubmit\b|type=["']submit["']|<input\b|<textarea\b|<select\b)/i,
  payments: /\b(payment|checkout|billing|invoice|stripe|paddle|paidAmount|charge)\b/i,
  auth: /\b(login|logout|signIn|signOut|password|authToken|accessToken|refreshToken|session)\b/i,
};

export interface ResolveDiffScopeParams {
  repoPath: string;
  request: DiffScopeRequest;
}

export interface ResolvedDiffScope {
  scope: DiffScope;
  changedFiles: string[];
  patch: string;
  patchTruncated: boolean;
  touchedAreas: DiffTouchedArea[];
}

export type ResolveDiffScopeResult = { ok: true; value: ResolvedDiffScope } | { ok: false; code: string; message: string };

export interface WriteDiffArtifactsParams {
  runId: string;
  runFolder: string;
  resolved: ResolvedDiffScope;
}

interface PrBaseParams {
  repoPath: string;
  pr: number;
}

interface RefExistsParams {
  repoPath: string;
  ref: string;
}

interface TouchedAreasParams {
  changedFiles: string[];
  patch: string;
}

async function prBaseRef({ repoPath, pr }: PrBaseParams): Promise<string> {
  const { stdout } = await execFileAsync("gh", ["pr", "view", String(pr), "--json", "baseRefName", "--jq", ".baseRefName"], { cwd: repoPath, encoding: "utf8" });
  const base = stdout.trim();
  if (base === "") {
    throw new Error(`gh pr view ${pr} returned no baseRefName`);
  }
  return base;
}

async function refExists({ repoPath, ref }: RefExistsParams): Promise<boolean> {
  try {
    await git({ repoPath, args: ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`] });
    return true;
  } catch {
    return false;
  }
}

function touchedAreasOf({ changedFiles, patch }: TouchedAreasParams): DiffTouchedArea[] {
  const changedLines = patch.split("\n").filter((line) => (line.startsWith("+") || line.startsWith("-")) && !line.startsWith("+++") && !line.startsWith("---"));
  const areas: DiffTouchedArea[] = ["forms", "payments", "auth"];
  return areas.filter((area) => changedFiles.some((file) => AREA_PATH_PATTERNS[area].test(file)) || changedLines.some((line) => AREA_LINE_PATTERNS[area].test(line)));
}

/** Read-only: resolves the base (a PR's base branch via `gh`, preferring `origin/<base>`), the merge-base, changed files and the patch. */
export async function resolveDiffScope({ repoPath, request }: ResolveDiffScopeParams): Promise<ResolveDiffScopeResult> {
  let base: string;
  try {
    base = request.pr === undefined ? (request.base ?? "") : await prBaseRef({ repoPath, pr: request.pr });
  } catch (error) {
    return { ok: false, code: "diff-base-unresolved", message: `could not resolve PR #${request.pr} base: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` };
  }
  const remoteBase = `origin/${base}`;
  const ref = request.pr !== undefined && await refExists({ repoPath, ref: remoteBase }) ? remoteBase : base;
  if (!(await refExists({ repoPath, ref }))) {
    return { ok: false, code: "diff-base-unresolved", message: `base ref ${ref} does not resolve to a commit in ${repoPath}` };
  }
  try {
    const mergeBase = (await git({ repoPath, args: ["merge-base", ref, "HEAD"] })).trim();
    const tracked = (await git({ repoPath, args: ["diff", "--name-only", mergeBase, "--", ".", ":(exclude).sentra"] })).split("\n");
    const untracked = (await git({ repoPath, args: ["ls-files", "--others", "--exclude-standard", "--", ".", ":(exclude).sentra"] })).split("\n");
    const changedFiles = [...new Set([...tracked, ...untracked].map((file) => file.trim()).filter((file) => file !== "" && !file.startsWith(SENTRA_PATH_PREFIX)))].sort();
    if (changedFiles.length === 0) {
      return { ok: false, code: "diff-empty", message: `no changes between ${ref} (merge-base ${mergeBase.slice(0, 12)}) and the working tree` };
    }
    const fullPatch = await git({ repoPath, args: ["diff", "--no-color", mergeBase, "--", ".", ":(exclude).sentra"] });
    const patchTruncated = fullPatch.length > MAX_PATCH_CHARS;
    const patch = patchTruncated ? `${fullPatch.slice(0, MAX_PATCH_CHARS)}\n... [patch truncated; read the changed files directly]\n` : fullPatch;
    return {
      ok: true,
      value: {
        scope: { kind: "diff", base: ref, mergeBase, pr: request.pr ?? null },
        changedFiles,
        patch,
        patchTruncated,
        touchedAreas: touchedAreasOf({ changedFiles, patch: fullPatch }),
      },
    };
  } catch (error) {
    return { ok: false, code: "diff-failed", message: error instanceof Error ? error.message.split("\n")[0] ?? "git diff failed" : String(error) };
  }
}

const MOBILE_PATH = /responsive|sidebar|mobile|breakpoint|media-quer|drawer|hamburger/i;
const NETWORK_INFRA_PATH = /(^|[/._-])(http[-_.]?client|api[-_.]?client|fetch[-_.]?(wrapper|client)|interceptors?|axios|retry|timeouts?|service[-_.]?worker|sw|offline|network[-_.]?(status|state|error|client)|throttl\w*|slow[-_.]?conn\w*)([/._-]|$)/i;
const LOADING_COMPONENT_PATH = /(^|[/._-])(loading|loaders?|skeletons?|spinners?|suspense)([/._-]|$)/i;
const PAGE_LEVEL_PATH = /(^|\/)(pages?|routes?|views?|screens?)\//i;

export interface NetworkTriggerParams {
  changedFiles: readonly string[];
}

export function networkTriggerOf({ changedFiles }: NetworkTriggerParams): string | null {
  return changedFiles.find((path) => NETWORK_INFRA_PATH.test(path) || (LOADING_COMPONENT_PATH.test(path) && !PAGE_LEVEL_PATH.test(path))) ?? null;
}

/** `diff.json` + `diff.patch` in the run folder: the walkthrough author's whole input in diff scope. */
export function writeDiffArtifacts({ runId, runFolder, resolved }: WriteDiffArtifactsParams): DiffSummary {
  writeFileSync(join(runFolder, "diff.patch"), resolved.patch, "utf8");
  const networkTrigger = networkTriggerOf({ changedFiles: resolved.changedFiles });
  const summary = DiffSummarySchema.parse({
    runId,
    base: resolved.scope.base,
    mergeBase: resolved.scope.mergeBase,
    pr: resolved.scope.pr,
    changedFiles: resolved.changedFiles,
    patchPath: "diff.patch",
    patchTruncated: resolved.patchTruncated,
    touchedAreas: resolved.touchedAreas,
    maxChaosTests: resolved.touchedAreas.length > 0 ? 1 : 0,
    touchesMobile: resolved.changedFiles.some((path) => MOBILE_PATH.test(path)),
    touchesNetwork: networkTrigger !== null,
    ...(networkTrigger === null ? {} : { networkTrigger }),
  });
  if (networkTrigger !== null) {
    process.stderr.write(`sentra: touchesNetwork triggered by ${networkTrigger}\n`);
  }
  writeJsonAtomic({ path: join(runFolder, "diff.json"), value: summary });
  return summary;
}
