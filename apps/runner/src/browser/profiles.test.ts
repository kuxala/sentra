import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FixtureDeclaration } from "@sentra/contracts";
import {
  assessProfile,
  builtInProfileDefinitions,
  computeProfileHash,
  freezeProfile,
  getBuiltInProfile,
  listBuiltInProfiles,
} from "./profiles";

const noFixture: FixtureDeclaration = { declared: false };
const fixture: FixtureDeclaration = {
  declared: true,
  fixtureId: "fx",
  instanceOwnership: "run-owned-disposable",
  stateSeed: "seed",
  allowedMutations: [],
};

describe("built-in profiles", () => {
  it("resolves the five demo bundles with distinct hashes", () => {
    const profiles = listBuiltInProfiles();
    assert.deepEqual(
      profiles.map((profile) => profile.id),
      ["desktop-baseline", "mobile-layout", "slow-connection", "service-failure", "impatient-user"],
    );
    assert.equal(new Set(profiles.map((profile) => profile.resolvedHash)).size, 5);
  });

  it("hashes deterministically and changes the hash when a setting changes", () => {
    const [first] = builtInProfileDefinitions();
    assert.ok(first);
    assert.equal(computeProfileHash(first), computeProfileHash(structuredClone(first)));
    const changed = { ...first, screen: { ...first.screen, deviceScaleFactor: 2 } };
    assert.notEqual(computeProfileHash(first), computeProfileHash(changed));
  });
});

describe("freezeProfile", () => {
  it("rejects unknown or unsupported combinations", () => {
    const [first] = builtInProfileDefinitions();
    assert.ok(first);
    assert.throws(() => freezeProfile({ ...first, engine: "webkit", cpuSlowdownRate: 4 }));
    assert.throws(() =>
      freezeProfile({
        ...first,
        network: { mode: "throttled", scope: "page", addedLatencyMs: 150, downloadKbitPerSecond: 1500, uploadKbitPerSecond: 750 },
      }),
    );
  });
});

describe("assessProfile", () => {
  it("accepts a normal profile without a fixture", () => {
    const profile = getBuiltInProfile("desktop-baseline");
    assert.deepEqual(assessProfile({ profile, fixture: noFixture }), { status: "accepted" });
  });

  it("refuses service-failure outside a declared disposable fixture", () => {
    const profile = getBuiltInProfile("service-failure");
    const refused = assessProfile({ profile, fixture: noFixture });
    assert.equal(refused.status, "rejected");
    assert.equal(refused.status === "rejected" && refused.code, "fixture-required");
    assert.deepEqual(assessProfile({ profile, fixture }), { status: "accepted" });
  });

  it("refuses a profile whose hash does not match its content", () => {
    const profile = getBuiltInProfile("desktop-baseline");
    assert.ok(profile);
    const tampered = { ...profile, screen: { ...profile.screen, deviceScaleFactor: 3 } };
    const result = assessProfile({ profile: tampered, fixture: noFixture });
    assert.equal(result.status === "rejected" && result.code, "profile-hash-mismatch");
  });

  it("refuses engines this runner cannot start instead of substituting Chromium", () => {
    const [first] = builtInProfileDefinitions();
    assert.ok(first);
    const webkit = freezeProfile({ ...first, engine: "webkit" });
    const result = assessProfile({ profile: webkit, fixture: noFixture });
    assert.equal(result.status === "rejected" && result.code, "engine-unsupported");
  });
});
