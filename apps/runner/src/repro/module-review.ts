import { createHash } from "node:crypto";

/**
 * Static review of a repro module before it runs. This is a guard against accidents and obvious escapes, not a
 * sandbox: the runtime import hook and the stripped globals add depth, but a hostile module is out of scope.
 * Patterns are matched on the raw source (comments and strings included) so nothing can hide from the scan; the
 * price is a rare false positive, reported with its line so the author can reword.
 */

export interface ForbiddenPattern {
  pattern: RegExp;
  reason: string;
}

export const FORBIDDEN_PATTERNS: readonly ForbiddenPattern[] = [
  { pattern: /\bimport\b(?!\.meta\b)/, reason: "imports are not allowed; use only the injected context" },
  { pattern: /\bexport\s*(\*|\{[^}]*\})\s*from\b/, reason: "re-exports from other modules are not allowed" },
  { pattern: /\brequire\s*\(/, reason: "require is not allowed" },
  { pattern: /playwright/i, reason: "Playwright is not available; every browser step goes through the injected context" },
  { pattern: /\bnode:/, reason: "Node built-in modules are not allowed" },
  { pattern: /\bchild_process\b/, reason: "spawning processes is not allowed" },
  { pattern: /\bprocess\s*[.[]/, reason: "process access is not allowed" },
  { pattern: /\bglobalThis\b/, reason: "globalThis access is not allowed" },
  { pattern: /\bglobal\s*[.[]/, reason: "global access is not allowed" },
  { pattern: /\beval\s*\(/, reason: "eval is not allowed" },
  { pattern: /\b(?:new\s+)?Function\s*\(/, reason: "dynamic code construction is not allowed" },
  { pattern: /\bfetch\s*\(/, reason: "direct network access is not allowed" },
  { pattern: /\b(?:WebSocket|XMLHttpRequest|EventSource|Worker|SharedWorker)\b/, reason: "direct network or thread access is not allowed" },
];

export interface ModuleViolation {
  line: number;
  reason: string;
}

export type ModuleReview = { status: "accepted" } | { status: "rejected"; violations: ModuleViolation[] };

export function reviewReproModule({ source }: { source: string }): ModuleReview {
  const violations: ModuleViolation[] = [];
  source.split("\n").forEach((text, index) => {
    for (const { pattern, reason } of FORBIDDEN_PATTERNS) {
      if (pattern.test(text)) {
        violations.push({ line: index + 1, reason });
      }
    }
  });
  if (!/\breproduce\b/.test(source)) {
    violations.push({ line: 1, reason: "the module must export an async function named reproduce" });
  }
  return violations.length === 0 ? { status: "accepted" } : { status: "rejected", violations };
}

export function describeViolations({ violations }: { violations: ModuleViolation[] }): string {
  return violations
    .slice(0, 5)
    .map((violation) => `line ${violation.line}: ${violation.reason}`)
    .join("; ");
}

/** Hash of the exact bytes that are reviewed and executed. Any edit changes it. */
export function hashReproModule({ bytes }: { bytes: Buffer }): string {
  return createHash("sha256").update(bytes).digest("hex");
}
