import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type { GithubIdentity } from "@sentra/contracts";
import { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, generateSecret } from "jose";
import type { CryptoKey, JWK, JWTPayload, JWTVerifyGetKey } from "jose";
import { createAuthMiddleware } from "./auth.middleware";
import type { CloudEnv } from "./auth.middleware";
import { GITHUB_OIDC_ISSUER, createGithubOidcVerifier } from "./github-oidc";
import type { GithubOidcRejectionReason, GithubOidcVerifier } from "./github-oidc";

const AUDIENCE = "sentra-cloud";
const KEY_ID = "test-key-1";

/** GitHub claim names, with numeric ids as GitHub sends them. */
const BASE_CLAIMS: JWTPayload = {
  repository: "acme/shop",
  repository_id: 1296269,
  repository_owner: "acme",
  repository_owner_id: 42,
  repository_visibility: "public",
  ref: "refs/pull/7/merge",
  sha: "0123456789abcdef0123456789abcdef01234567",
  event_name: "pull_request",
  run_id: 987654321,
  actor: "octocat",
};

const EXPECTED_IDENTITY: GithubIdentity = {
  repository: "acme/shop",
  repositoryId: "1296269",
  repositoryOwner: "acme",
  repositoryOwnerId: "42",
  repositoryVisibility: "public",
  ref: "refs/pull/7/merge",
  sha: "0123456789abcdef0123456789abcdef01234567",
  eventName: "pull_request",
  workflowRunId: "987654321",
  actor: "octocat",
};

const DEV_IDENTITY: GithubIdentity = {
  repository: "acme/shop",
  repositoryId: "1",
  repositoryOwner: "acme",
  repositoryOwnerId: "2",
  repositoryVisibility: "public",
  ref: "refs/pull/7/merge",
  sha: "0123456789abcdef0123456789abcdef01234567",
  eventName: "pull_request",
  workflowRunId: "9",
  actor: "dev",
};

interface TestKeys {
  privateKey: CryptoKey;
  otherPrivateKey: CryptoKey;
  keySet: JWTVerifyGetKey;
  verifier: GithubOidcVerifier;
}

let keys: TestKeys;

before(async () => {
  const published = await generateKeyPair("RS256");
  const unpublished = await generateKeyPair("RS256");
  const publicJwk: JWK = {
    ...(await exportJWK(published.publicKey)),
    kid: KEY_ID,
    alg: "RS256",
    use: "sig",
  };
  const keySet = createLocalJWKSet({ keys: [publicJwk] });
  keys = {
    privateKey: published.privateKey,
    otherPrivateKey: unpublished.privateKey,
    keySet,
    verifier: createGithubOidcVerifier({ audience: AUDIENCE, keySet }),
  };
});

type Expiration = number | "omit";

interface SignTestTokenOptions {
  claims?: JWTPayload;
  audience?: string;
  issuer?: string;
  expiresAt?: Expiration;
  algorithm?: "RS256" | "HS256";
  signingKey?: CryptoKey;
}

/** Signs a token shaped like GitHub's, with only the requested claim or header changed. */
async function signTestToken({
  claims = {},
  audience = AUDIENCE,
  issuer = GITHUB_OIDC_ISSUER,
  expiresAt = Math.floor(Date.now() / 1000) + 600,
  algorithm = "RS256",
  signingKey,
}: SignTestTokenOptions = {}): Promise<string> {
  const token = new SignJWT({ ...BASE_CLAIMS, ...claims })
    .setProtectedHeader({ alg: algorithm, kid: KEY_ID })
    .setIssuedAt()
    .setIssuer(issuer)
    .setAudience(audience);

  if (expiresAt !== "omit") {
    token.setExpirationTime(expiresAt);
  }

  if (algorithm === "HS256") {
    return token.sign(await generateSecret("HS256"));
  }
  return token.sign(signingKey ?? keys.privateKey);
}

async function rejectedReason({
  token,
}: {
  token: Promise<string> | string;
}): Promise<GithubOidcRejectionReason> {
  const result = await keys.verifier.verify({ token: await token });
  if (result.status !== "rejected") {
    assert.fail(`expected a rejected token, got ${result.status}`);
  }
  return result.reason;
}

describe("GitHub OIDC verifier", () => {
  it("accepts a valid token and maps claims to a GithubIdentity with string ids", async () => {
    const result = await keys.verifier.verify({ token: await signTestToken() });
    assert.deepEqual(result, { status: "ok", identity: EXPECTED_IDENTITY });
  });

  it("rejects a token minted for another audience", async () => {
    assert.equal(await rejectedReason({ token: signTestToken({ audience: "another-api" }) }), "bad_audience");
  });

  it("rejects a token from another issuer", async () => {
    assert.equal(await rejectedReason({ token: signTestToken({ issuer: "https://example.com" }) }), "bad_issuer");
  });

  it("rejects a token that expired five minutes ago", async () => {
    const expiresAt = Math.floor(Date.now() / 1000) - 300;
    assert.equal(await rejectedReason({ token: signTestToken({ expiresAt }) }), "expired");
  });

  it("rejects a token signed with an algorithm other than RS256", async () => {
    assert.equal(await rejectedReason({ token: signTestToken({ algorithm: "HS256" }) }), "bad_signature");
  });

  it("rejects a token signed with a key the JWKS does not publish", async () => {
    const token = signTestToken({ signingKey: keys.otherPrivateKey });
    assert.equal(await rejectedReason({ token }), "bad_signature");
  });

  it("rejects a malformed token", async () => {
    assert.equal(await rejectedReason({ token: "definitely-not-a-jwt" }), "malformed");
  });

  it("rejects a token without an expiry claim", async () => {
    assert.equal(await rejectedReason({ token: signTestToken({ expiresAt: "omit" }) }), "bad_claims");
  });

  it("rejects claims that do not match the GithubIdentity schema", async () => {
    // JSON serialization drops undefined, so `repository_owner_id` is missing from the token.
    const token = signTestToken({ claims: { repository_owner_id: undefined } });
    assert.equal(await rejectedReason({ token }), "bad_claims");
  });
});

function createTestApp({ devAuth }: { devAuth: boolean }): Hono<CloudEnv> {
  const app = new Hono<CloudEnv>();
  app.use("/v1/*", createAuthMiddleware({ verifier: keys.verifier, devAuth }));
  app.get("/v1/whoami", (c) => c.json({ identity: c.get("identity") }));
  return app;
}

describe("cloud auth middleware", () => {
  it("returns 401 without an Authorization header", async () => {
    const response = await createTestApp({ devAuth: false }).request("/v1/whoami");
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized" });
  });

  it("returns 401 for a non-bearer Authorization scheme", async () => {
    const token = await signTestToken();
    const response = await createTestApp({ devAuth: false }).request("/v1/whoami", {
      headers: { Authorization: `Basic ${token}` },
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized" });
  });

  it("returns 401 with the fixed rejection reason for a rejected token", async () => {
    const expiresAt = Math.floor(Date.now() / 1000) - 300;
    const token = await signTestToken({ expiresAt });
    const response = await createTestApp({ devAuth: false }).request("/v1/whoami", {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized", message: "expired" });
  });

  it("accepts a valid bearer token and exposes the identity to the handler", async () => {
    const token = await signTestToken();
    const response = await createTestApp({ devAuth: false }).request("/v1/whoami", {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { identity: EXPECTED_IDENTITY });
  });

  it("ignores the dev identity header when dev auth is disabled", async () => {
    const response = await createTestApp({ devAuth: false }).request("/v1/whoami", {
      headers: { "x-sentra-dev-identity": JSON.stringify(DEV_IDENTITY) },
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized" });
  });

  it("accepts the dev identity header when dev auth is enabled", async () => {
    const response = await createTestApp({ devAuth: true }).request("/v1/whoami", {
      headers: { "x-sentra-dev-identity": JSON.stringify(DEV_IDENTITY) },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { identity: DEV_IDENTITY });
  });

  it("rejects a dev identity header that fails the schema", async () => {
    const response = await createTestApp({ devAuth: true }).request("/v1/whoami", {
      headers: { "x-sentra-dev-identity": JSON.stringify({ repository: "acme/shop" }) },
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized", message: "bad_claims" });
  });

  it("does not accept a token from the query string or a cookie", async () => {
    const token = await signTestToken();
    const response = await createTestApp({ devAuth: false }).request(
      `/v1/whoami?access_token=${token}`,
      { headers: { Cookie: `sentra_token=${token}` } },
    );
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized" });
  });
});
