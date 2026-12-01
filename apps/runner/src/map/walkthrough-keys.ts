import { createHash } from "node:crypto";

const FAMILIES: ReadonlySet<string> = new Set(["FN", "CH", "VS"]);
const DEFAULT_FAMILY = "FN";
const FALLBACK_SEGMENT = "KEY";
const RESERVED_SEGMENT = "PAGE";
const RESERVED_REPLACEMENT = "PG";
const MAX_SEGMENT_LENGTH = 4;
const HASH_LENGTH = 2;
const NAME_PATTERN = /^(FN|CH|VS)(-[A-Z][A-Z0-9]{0,3})+$/;

/** A step key that compiles: `<FN|CH|VS>` then 1+ segments of letter-led uppercase alphanumerics, at most 4 characters each. */
export function isStepKey({ key }: { key: string }): boolean {
  return NAME_PATTERN.test(key) && !key.split("-").includes(RESERVED_SEGMENT);
}

function segmentOf({ raw }: { raw: string }): string {
  const letterLed = /^[A-Z]/.test(raw) ? raw : `N${raw}`;
  const segment = letterLed.slice(0, MAX_SEGMENT_LENGTH);
  return segment === RESERVED_SEGMENT ? RESERVED_REPLACEMENT : segment;
}

function normalisedKey({ key }: { key: string }): string {
  const parts = key.toUpperCase().split(/[^A-Z0-9]+/).filter((part) => part !== "");
  const [first, ...rest] = parts;
  const family = first !== undefined && FAMILIES.has(first) ? first : DEFAULT_FAMILY;
  const bodyParts = first !== undefined && FAMILIES.has(first) ? rest : parts;
  const body = bodyParts.map((raw) => segmentOf({ raw }));
  return [family, ...(body.length === 0 ? [FALLBACK_SEGMENT] : body)].join("-");
}

function hashedKey({ normalised, authored, attempt }: { normalised: string; authored: string; attempt: number }): string {
  const digest = createHash("sha1").update(`${authored}#${attempt}`).digest("hex");
  const hash = parseInt(digest.slice(0, 6), 16).toString(36).toUpperCase().padStart(HASH_LENGTH, "0").slice(-HASH_LENGTH);
  const segments = normalised.split("-");
  const last = segments.length > 1 ? (segments.pop() ?? FALLBACK_SEGMENT) : FALLBACK_SEGMENT;
  return [...segments, `${last.slice(0, MAX_SEGMENT_LENGTH - HASH_LENGTH)}${hash}`].join("-");
}

export interface ResolveStepKeysParams {
  /** Every authored step key across all docs, in index order. */
  authoredKeys: readonly string[];
}

/**
 * Authored step key -> the key compiled into the plan. A key that already compiles is kept; any other is normalised
 * (uppercase, letter-led segments of at most 4 characters), and a collision gets a stable hash suffix. Same input, same output.
 */
export function resolveStepKeys({ authoredKeys }: ResolveStepKeysParams): Map<string, string> {
  const resolved = new Map<string, string>();
  const taken = new Set<string>();
  for (const key of authoredKeys) {
    if (isStepKey({ key }) && !taken.has(key)) {
      resolved.set(key, key);
      taken.add(key);
    }
  }
  for (const authored of authoredKeys) {
    if (resolved.has(authored)) {
      continue;
    }
    const normalised = normalisedKey({ key: authored });
    let candidate = normalised;
    for (let attempt = 0; taken.has(candidate); attempt += 1) {
      candidate = hashedKey({ normalised, authored, attempt });
    }
    resolved.set(authored, candidate);
    taken.add(candidate);
  }
  return resolved;
}
