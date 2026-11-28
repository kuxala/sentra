const SENSITIVE_KEY_PATTERN =
  /(token|secret|password|passwd|pwd|authorization|api[-_]?key|apikey|session|cookie|auth|signature|credential)/i;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const KEY_VALUE_PATTERN = /\b([A-Za-z0-9_-]+)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&,;"']+)/g;

const REDACTED = "[redacted]";

/** Strips credentials from free text: bearer tokens, JWTs and `key=value` pairs with sensitive keys. */
export function redactText(text: string): string {
  return text
    .replace(BEARER_PATTERN, `Bearer ${REDACTED}`)
    .replace(JWT_PATTERN, REDACTED)
    .replace(KEY_VALUE_PATTERN, (match: string, key: string, separator: string) =>
      SENSITIVE_KEY_PATTERN.test(key) ? `${key}${separator}${REDACTED}` : match,
    );
}

/** Drops URL userinfo and the values of sensitive query parameters and the fragment. */
export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = "";
    url.password = "";
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        url.searchParams.set(key, REDACTED);
      }
    }
    return url.toString();
  } catch {
    return redactText(raw);
  }
}
