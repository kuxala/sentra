import { isBotProtection } from "@sentra/contracts";

/**
 * Public-target checks for `sentra --url https://…`: the ownership confirmation, the terminal test
 * and the first load. Nothing here exits the process or touches argv, so a run can reuse it and a
 * test can drive it with a fake terminal and a fake `fetch`.
 */

export const OWNERSHIP_QUESTION = "Do you own this site or have permission to test it? [y/N]";

const FIRST_LOAD_TIMEOUT_MS = 10_000;
const AFFIRMATIVE_ANSWER = /^y(?:es)?$/i;
const TITLE_PATTERN = /<title[^>]*>([\s\S]*?)<\/title>/i;

export interface OwnershipCheck {
  /** stdin and stdout are a TTY and the run is not in CI. */
  isInteractive: boolean;
  /** `--yes`: the user already stated ownership. */
  yes: boolean;
  confirm: (question: string) => Promise<string>;
}

export type OwnershipResult =
  | { kind: "confirmed" }
  | { kind: "declined" }
  | { kind: "needs-yes"; message: string };

export async function resolveOwnership({ isInteractive, yes, confirm }: OwnershipCheck): Promise<OwnershipResult> {
  if (yes) {
    return { kind: "confirmed" };
  }
  if (!isInteractive) {
    return { kind: "needs-yes", message: `${OWNERSHIP_QUESTION} Non-interactive: pass --yes.` };
  }
  const answer = await confirm(OWNERSHIP_QUESTION);
  return AFFIRMATIVE_ANSWER.test(answer.trim()) ? { kind: "confirmed" } : { kind: "declined" };
}

export function isInteractiveTerminal(): boolean {
  return process.stdin.isTTY === true && process.stdout.isTTY === true && !process.env["CI"];
}

/** The document title of an untrusted page; empty when there is none. */
export function pageTitle(html: string): string {
  return TITLE_PATTERN.exec(html)?.[1]?.trim() ?? "";
}

export interface FirstLoadCheck {
  appUrl: string;
  fetchImpl?: typeof fetch;
}

export type FirstLoadResult =
  | { kind: "ok"; status: number; title: string }
  | { kind: "blocked" }
  | { kind: "unreachable"; reason: string };

export async function checkFirstLoad({ appUrl, fetchImpl }: FirstLoadCheck): Promise<FirstLoadResult> {
  const doFetch = fetchImpl ?? fetch;
  let status: number;
  let title: string;
  try {
    const response = await doFetch(appUrl, { method: "GET", signal: AbortSignal.timeout(FIRST_LOAD_TIMEOUT_MS) });
    status = response.status;
    title = pageTitle(await response.text());
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { kind: "unreachable", reason };
  }
  return isBotProtection({ status, title }) ? { kind: "blocked" } : { kind: "ok", status, title };
}
