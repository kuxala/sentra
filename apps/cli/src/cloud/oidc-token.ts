/**
 * GitHub Actions OIDC token source. The CLI proves who it is to Sentra Cloud with the token the
 * workflow grants through `id-token: write`; there is no other credential, and the token never
 * leaves the CLI except in the `Authorization` header of a cloud request.
 *
 * GitHub docs: "OpenID Connect reference" (the token request URL and its bearer token come from
 * `ACTIONS_ID_TOKEN_REQUEST_URL` and `ACTIONS_ID_TOKEN_REQUEST_TOKEN`, the audience is a query
 * parameter and the answer carries the token in `value`).
 */

export const GITHUB_OIDC_UNAVAILABLE_REASON =
  "GitHub OIDC is unavailable (not in GitHub Actions, a fork pull request, or the workflow lacks id-token: write)";

/** GitHub tokens live about five minutes; renew well before the first request could see an expired one. */
const TOKEN_CACHE_MS = 4 * 60 * 1000;

export type OidcTokenResult =
  | { kind: "ok"; token: string }
  | { kind: "unavailable"; reason: string };

export interface OidcTokenSource {
  /** A fresh token from the Actions token endpoint, cached for four minutes. Never logged. */
  getToken(): Promise<OidcTokenResult>;
}

export interface OidcTokenSourceConfig {
  audience: string;
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

interface TokenCache {
  token: string;
  expiresAt: number;
}

export function createOidcTokenSource({ audience, env, fetchImpl }: OidcTokenSourceConfig): OidcTokenSource {
  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  const doFetch = fetchImpl ?? fetch;

  if (requestUrl === undefined || requestUrl === "" || requestToken === undefined || requestToken === "") {
    return { getToken: async () => ({ kind: "unavailable", reason: GITHUB_OIDC_UNAVAILABLE_REASON }) };
  }

  let cache: TokenCache | null = null;

  return {
    async getToken(): Promise<OidcTokenResult> {
      if (cache !== null && cache.expiresAt > Date.now()) {
        return { kind: "ok", token: cache.token };
      }
      cache = null;

      let url: URL;
      try {
        url = new URL(requestUrl);
      } catch {
        return { kind: "unavailable", reason: "GitHub OIDC token request URL is not a valid URL" };
      }
      url.searchParams.set("audience", audience);

      let response: Response;
      try {
        response = await doFetch(url, {
          headers: { authorization: `Bearer ${requestToken}`, accept: "application/json" },
        });
      } catch {
        return { kind: "unavailable", reason: "GitHub OIDC token request failed (network error)" };
      }

      if (!response.ok) {
        await discardBody({ response });
        return { kind: "unavailable", reason: `GitHub OIDC token request failed (HTTP ${response.status})` };
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return { kind: "unavailable", reason: "GitHub OIDC token response is not JSON" };
      }

      const token = isRecord(body) ? body.value : undefined;
      if (typeof token !== "string" || token.length === 0) {
        return { kind: "unavailable", reason: "GitHub OIDC token response has no value" };
      }

      cache = { token, expiresAt: Date.now() + TOKEN_CACHE_MS };
      return { kind: "ok", token };
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function discardBody({ response }: { response: Response }): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The connection is already gone; nothing left to release.
  }
}
