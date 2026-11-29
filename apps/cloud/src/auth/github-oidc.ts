import type { GithubIdentity } from "@sentra/contracts";
import { GithubIdentitySchema } from "@sentra/contracts";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import type { JWTPayload, JWTVerifyGetKey } from "jose";

/**
 * Verifies GitHub Actions OIDC tokens. The cloud accepts `/v1` calls only from GitHub Actions:
 * signature, issuer, audience and expiry come from the token itself, never from client-supplied
 * identity headers.
 *
 * Claim names are from the GitHub OIDC reference: `repository`, `repository_id`,
 * `repository_owner`, `repository_owner_id`, `repository_visibility`, `ref`, `sha`, `event_name`,
 * `run_id`, `actor`. Numeric ids arrive as numbers and become strings in `GithubIdentity`.
 */

/** Issuer of every GitHub Actions OIDC token. Exact match required. */
export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";

/** jose key resolver: the remote GitHub JWKS in production, a local key set in tests. */
export type GithubOidcKeySet = JWTVerifyGetKey;

/** Fixed words only: never token content, never a jose error message. */
export type GithubOidcRejectionReason =
  | "expired"
  | "bad_signature"
  | "bad_audience"
  | "bad_issuer"
  | "bad_claims"
  | "malformed";

export type GithubOidcVerificationResult =
  | { status: "ok"; identity: GithubIdentity }
  | { status: "rejected"; reason: GithubOidcRejectionReason };

export interface GithubOidcVerifierOptions {
  /** Expected `aud` claim. `sentra-cloud` in production. */
  audience: string;
  keySet: GithubOidcKeySet;
}

export interface GithubOidcVerifyInput {
  token: string;
}

export interface GithubOidcVerifier {
  verify: (input: GithubOidcVerifyInput) => Promise<GithubOidcVerificationResult>;
}

/** The GitHub Actions JWKS. Fetched and cached by jose; never fetched with a caller's token. */
export function createRemoteGithubKeySet(): GithubOidcKeySet {
  return createRemoteJWKSet(new URL(`${GITHUB_OIDC_ISSUER}/.well-known/jwks`));
}

export function createGithubOidcVerifier({
  audience,
  keySet,
}: GithubOidcVerifierOptions): GithubOidcVerifier {
  return {
    verify: async ({ token }) => {
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, keySet, {
          algorithms: ["RS256"],
          issuer: GITHUB_OIDC_ISSUER,
          audience,
          clockTolerance: 60,
          // GitHub always mints an expiry; a token without one is not accepted.
          requiredClaims: ["exp"],
        }));
      } catch (error) {
        return { status: "rejected", reason: toRejectionReason(error) };
      }

      const identity = parseGithubIdentity(payload);
      if (identity === null) {
        return { status: "rejected", reason: "bad_claims" };
      }
      return { status: "ok", identity };
    },
  };
}

/** Maps the verified claims onto the contract shape. Any missing or malformed claim fails the parse. */
function parseGithubIdentity(payload: JWTPayload): GithubIdentity | null {
  const parsed = GithubIdentitySchema.safeParse({
    repository: payload.repository,
    repositoryId: toClaimId(payload.repository_id),
    repositoryOwner: payload.repository_owner,
    repositoryOwnerId: toClaimId(payload.repository_owner_id),
    repositoryVisibility: payload.repository_visibility,
    ref: payload.ref,
    sha: payload.sha,
    eventName: payload.event_name,
    workflowRunId: toClaimId(payload.run_id),
    actor: payload.actor,
  });
  return parsed.success ? parsed.data : null;
}

/** GitHub sends numeric ids; the contract stores ids as digit strings. */
function toClaimId(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return String(value);
  }
  return undefined;
}

/**
 * Maps jose failures onto the fixed reason vocabulary. Anything that is not a recognisable,
 * authenticated token is rejected; an unexpected error becomes `malformed`, never a pass.
 */
function toRejectionReason(error: unknown): GithubOidcRejectionReason {
  if (error instanceof errors.JWTExpired) {
    return "expired";
  }
  if (error instanceof errors.JWTClaimValidationFailed) {
    if (error.claim === "aud") {
      return "bad_audience";
    }
    if (error.claim === "iss") {
      return "bad_issuer";
    }
    return "bad_claims";
  }
  if (error instanceof errors.JWSSignatureVerificationFailed) {
    return "bad_signature";
  }
  // RS256 is the only accepted algorithm, so a token signed another way is a signature failure.
  if (error instanceof errors.JOSEAlgNotAllowed) {
    return "bad_signature";
  }
  if (error instanceof errors.JWKSNoMatchingKey) {
    return "bad_signature";
  }
  return "malformed";
}
