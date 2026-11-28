import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FixtureDeclaration } from "@sentra/contracts";
import { evaluateRequest, isLocalOrPrivateHost } from "./network-policy";

const targetOrigin = "http://127.0.0.1:5291";
const noFixture: FixtureDeclaration = { declared: false };
const fixture: FixtureDeclaration = {
  declared: true,
  fixtureId: "fx",
  instanceOwnership: "run-owned-disposable",
  stateSeed: "seed",
  allowedMutations: [{ method: "POST", relativePath: "/api/submit" }],
};

describe("evaluateRequest", () => {
  it("allows same-origin reads", () => {
    assert.deepEqual(
      evaluateRequest({ url: `${targetOrigin}/api/items?page=2`, method: "GET", targetOrigin, fixture: noFixture }),
      { allowed: true },
    );
  });

  it("denies another origin, including another port on the same host", () => {
    for (const url of ["https://example.com/x", "http://127.0.0.1:5292/secret", "http://localhost:5291/"]) {
      assert.deepEqual(evaluateRequest({ url, method: "GET", targetOrigin, fixture: noFixture }), {
        allowed: false,
        reason: "off-origin",
      });
    }
  });

  it("denies unsupported schemes but lets inert ones through", () => {
    assert.deepEqual(evaluateRequest({ url: "file:///etc/passwd", method: "GET", targetOrigin, fixture: noFixture }), {
      allowed: false,
      reason: "unsupported-scheme",
    });
    assert.deepEqual(evaluateRequest({ url: "data:text/plain,hi", method: "GET", targetOrigin, fixture: noFixture }), {
      allowed: true,
    });
  });

  it("denies same-origin mutations without a fixture and allows only the listed one with it", () => {
    const post = { url: `${targetOrigin}/api/submit`, method: "POST", targetOrigin };
    assert.deepEqual(evaluateRequest({ ...post, fixture: noFixture }), { allowed: false, reason: "mutation-not-allowed" });
    assert.deepEqual(evaluateRequest({ ...post, fixture }), { allowed: true });
    assert.deepEqual(evaluateRequest({ ...post, url: `${targetOrigin}/api/other`, fixture }), {
      allowed: false,
      reason: "mutation-not-allowed",
    });
    assert.deepEqual(evaluateRequest({ ...post, method: "DELETE", fixture }), {
      allowed: false,
      reason: "mutation-not-allowed",
    });
  });
});

describe("isLocalOrPrivateHost", () => {
  it("accepts loopback and private ranges only", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]", "10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.5"]) {
      assert.equal(isLocalOrPrivateHost(host), true, host);
    }
    for (const host of ["example.com", "8.8.8.8", "172.32.0.1", "192.169.0.1", "169.58.204.79"]) {
      assert.equal(isLocalOrPrivateHost(host), false, host);
    }
  });
});
