import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildRunnerLabel, describeScreenMismatch } from "./label";
import type { AppliedScreen } from "./label";
import { getBuiltInProfile } from "./profiles";

const desktopReadBack: AppliedScreen = {
  innerWidth: 1440,
  innerHeight: 900,
  devicePixelRatio: 1,
  maxTouchPoints: 0,
  pointerCoarse: false,
};

describe("buildRunnerLabel", () => {
  it("takes viewport and touch from the page read-back and marks the screen emulated", () => {
    const profile = getBuiltInProfile("mobile-layout");
    assert.ok(profile);
    const label = buildRunnerLabel({
      profile,
      browserName: "Chromium",
      browserVersion: "159.0.8154.6",
      launchMode: "headless-shell",
      hostOs: "darwin 25.6.0 arm64",
      appliedScreen: { innerWidth: 390, innerHeight: 844, devicePixelRatio: 2, maxTouchPoints: 1, pointerCoarse: true },
    });
    assert.deepEqual(label.viewport, { width: 390, height: 844 });
    assert.equal(label.touch, true);
    assert.equal(label.emulated, true);
    assert.equal(label.runnerKind, "local");
    assert.equal(label.profile.resolvedHash, profile.resolvedHash);
  });

  it("never claims a device or OS coverage in the display text", () => {
    const profile = getBuiltInProfile("desktop-baseline");
    assert.ok(profile);
    const label = buildRunnerLabel({
      profile,
      browserName: "Chromium",
      browserVersion: "159.0.8154.6",
      launchMode: "headless-shell",
      hostOs: "darwin 25.6.0 arm64",
      appliedScreen: desktopReadBack,
    });
    assert.match(label.displayText, /diagnostic only/);
    assert.doesNotMatch(label.displayText, /iPhone|Android|Safari|Windows/);
  });
});

describe("describeScreenMismatch", () => {
  it("is null when the read-back matches the profile", () => {
    const profile = getBuiltInProfile("desktop-baseline");
    assert.ok(profile);
    assert.equal(describeScreenMismatch({ profile, appliedScreen: desktopReadBack }), null);
  });

  it("names a viewport, scale and touch mismatch", () => {
    const profile = getBuiltInProfile("mobile-layout");
    assert.ok(profile);
    const reason = describeScreenMismatch({ profile, appliedScreen: desktopReadBack });
    assert.ok(reason);
    assert.match(reason, /viewport/);
    assert.match(reason, /scale/);
    assert.match(reason, /touch/);
  });
});
