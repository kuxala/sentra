import { createHash } from "node:crypto";
import { BrowserProfileSchema } from "@sentra/contracts";
import type { BrowserProfile, CapabilityGap, Engine, FixtureDeclaration, TargetMode } from "@sentra/contracts";

/** A profile before its hash is resolved. Changing any value means a new revision and hash. */
export type ProfileDefinition = Omit<BrowserProfile, "resolvedHash">;

/** Engines this runner can start. WebKit and Firefox arrive in P13 and are rejected until then. */
export const SUPPORTED_ENGINES: readonly Engine[] = ["chromium"];

export type ProfileAssessment =
  | { status: "accepted" }
  | { status: "rejected"; code: ProfileRejectionCode; reason: string };

export type ProfileRejectionCode =
  | "profile-invalid"
  | "profile-hash-mismatch"
  | "profile-unsupported"
  | "engine-unsupported"
  | "fixture-required"
  | "not-implemented";

export interface AssessProfileParams {
  targetMode?: TargetMode | undefined;
  profile: unknown;
  fixture: FixtureDeclaration;
}

/** Deterministic JSON: object keys sorted, arrays keep order. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** First 16 hex characters of SHA-256 over the stable JSON of the definition (everything but the hash). */
export function computeProfileHash(definition: ProfileDefinition): string {
  return createHash("sha256").update(stableStringify(definition)).digest("hex").slice(0, 16);
}

/** Resolves a definition into an immutable, hashed profile. Throws on an invalid combination. */
export function freezeProfile(definition: ProfileDefinition): BrowserProfile {
  const profile = BrowserProfileSchema.parse({ ...definition, resolvedHash: computeProfileHash(definition) });
  return deepFreeze(profile);
}

function deepFreeze<Value extends object>(value: Value): Value {
  for (const item of Object.values(value)) {
    if (item !== null && typeof item === "object" && !Object.isFrozen(item)) {
      deepFreeze(item);
    }
  }
  return Object.freeze(value);
}

type BaseDefinition = Omit<ProfileDefinition, "id" | "screen" | "network">;

function cachePolicy(httpCache: "default" | "disabled"): BrowserProfile["cachePolicy"] {
  return { httpCache, serviceWorkers: "block" };
}

function desktopScreen(): BrowserProfile["screen"] {
  return { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, touch: false, input: "mouse" };
}

function baseDefinition(): BaseDefinition {
  return {
    revision: 1,
    engine: "chromium",
    apiRules: [],
    user: { kind: "normal" },
    cpuSlowdownRate: null,
    cachePolicy: cachePolicy("default"),
    pagesPerContext: 1,
    support: { status: "supported" },
    capabilityGaps: [],
  };
}

const POPUP_GAP: CapabilityGap = {
  capability: "popup-transport-unshaped",
  status: "unsupported",
  reason: "Shaping is per page target; a popup or extra page is unshaped, so the execution is BLOCKED",
};

/**
 * The five demo bundles from `docs/sentra-run/demo-profiles.md`. Initial configurable settings, not
 * measured device characteristics. Fixture request paths are defaults a fixture declaration must match.
 */
export function builtInProfileDefinitions(): ProfileDefinition[] {
  return [
    {
      ...baseDefinition(),
      id: "desktop-baseline",
      screen: desktopScreen(),
      network: { mode: "normal" },
    },
    {
      ...baseDefinition(),
      id: "mobile-layout",
      screen: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, touch: true, input: "touch" },
      network: { mode: "normal" },
    },
    {
      ...baseDefinition(),
      id: "slow-connection",
      screen: desktopScreen(),
      network: {
        mode: "throttled",
        scope: "page",
        addedLatencyMs: 150,
        downloadKbitPerSecond: 1500,
        uploadKbitPerSecond: 750,
      },
      cachePolicy: cachePolicy("disabled"),
      capabilityGaps: [{ ...POPUP_GAP }],
    },
    {
      ...baseDefinition(),
      id: "service-failure",
      screen: desktopScreen(),
      network: { mode: "normal" },
      apiRules: [
        {
          id: "orders-503",
          match: { method: "GET", relativePath: "/api/orders", occurrence: 1 },
          trigger: { kind: "after-step", stepIndex: 0 },
          fixtureOnly: true,
          fault: { kind: "http-error", status: 503, body: null },
        },
      ],
    },
    {
      ...baseDefinition(),
      id: "impatient-user",
      screen: desktopScreen(),
      network: { mode: "normal" },
      apiRules: [
        {
          id: "submit-delay",
          match: { method: "POST", relativePath: "/api/orders", occurrence: 1 },
          trigger: { kind: "after-step", stepIndex: 0 },
          fixtureOnly: true,
          fault: { kind: "delay", delayMs: 2000 },
        },
      ],
      user: {
        kind: "repeat-action",
        action: "double-click",
        count: 2,
        intervalMs: 50,
        trigger: { kind: "pending-request", match: { method: "POST", relativePath: "/api/orders", occurrence: 1 } },
      },
    },
  ];
}

export function listBuiltInProfiles(): BrowserProfile[] {
  return builtInProfileDefinitions().map(freezeProfile);
}

/** Ids refused by `assessProfile` until P6 supplies their real values. */
const PLACEHOLDER_PROFILE_IDS: readonly string[] = ["windows-chrome", "android-chrome"];

/**
 * Placeholders for the compat profiles so the built-in id enum stays exhaustive. Real values arrive in P6.
 * Deliberately outside `listBuiltInProfiles`: runs and `profiles` output keep the five original profiles.
 */
export function placeholderProfileDefinitions(): ProfileDefinition[] {
  return [
    { ...baseDefinition(), id: "windows-chrome", screen: desktopScreen(), network: { mode: "normal" }, browserChannel: "chrome" },
    {
      ...baseDefinition(),
      id: "android-chrome",
      screen: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, touch: true, input: "touch" },
      network: { mode: "normal" },
      browserChannel: "chrome",
    },
  ];
}

export function getBuiltInProfile(id: string): BrowserProfile | undefined {
  const placeholder = placeholderProfileDefinitions().find((definition) => definition.id === id);
  return placeholder === undefined ? listBuiltInProfiles().find((profile) => profile.id === id) : freezeProfile(placeholder);
}

/**
 * Accepts a profile only when it parses, its hash matches its content, the engine is runnable here and
 * API rules sit on a declared disposable fixture. Anything else is rejected, never substituted.
 */
export function assessProfile({ profile, fixture, targetMode }: AssessProfileParams): ProfileAssessment {
  const parsed = BrowserProfileSchema.safeParse(profile);
  if (!parsed.success) {
    return { status: "rejected", code: "profile-invalid", reason: parsed.error.issues.map((i) => i.message).join("; ") };
  }
  const { resolvedHash, ...definition } = parsed.data;
  const expectedHash = computeProfileHash(definition);
  if (resolvedHash !== expectedHash) {
    return {
      status: "rejected",
      code: "profile-hash-mismatch",
      reason: `resolvedHash ${resolvedHash} does not match content hash ${expectedHash}; resolve the profile with the runner`,
    };
  }
  if (PLACEHOLDER_PROFILE_IDS.includes(parsed.data.id)) {
    return { status: "rejected", code: "not-implemented", reason: `profile ${parsed.data.id} is a placeholder until P6` };
  }
  if (parsed.data.support.status === "unsupported") {
    return { status: "rejected", code: "profile-unsupported", reason: parsed.data.support.reason };
  }
  if (!SUPPORTED_ENGINES.includes(parsed.data.engine)) {
    return {
      status: "rejected",
      code: "engine-unsupported",
      reason: `engine ${parsed.data.engine} is not available in this runner (Chromium only until P13)`,
    };
  }
  if (parsed.data.apiRules.length > 0 && !fixture.declared && targetMode !== "public") {
    return {
      status: "rejected",
      code: "fixture-required",
      reason: "API fault rules run only on a declared run-owned disposable fixture",
    };
  }
  return { status: "accepted" };
}
