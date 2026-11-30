import type { CDPSession } from "playwright";
import type { ProfileIdentity } from "@sentra/contracts";

export interface ApplyIdentityParams {
  cdp: CDPSession;
  identity: ProfileIdentity;
}

export interface IdentityEngineCheckParams {
  identity: ProfileIdentity;
  browserVersion: string;
}

/**
 * Applies the identity axis to one page target, mirroring `sentra-fidelity/src/run.ts`: UA string,
 * `navigator.platform`, Accept-Language and full client hints in one `Emulation.setUserAgentOverride`.
 *
 * Measured on Chrome for Testing 158.0.8127.89 (macOS arm64, P6 spike): the page-target override is inherited
 * by same-process iframes and by dedicated workers for the UA string and every client hint, but a dedicated
 * worker's `navigator.platform` stays the host value (MacIntel). `Target.setAutoAttach` reaches the worker
 * target and Chrome accepts the override there, yet `navigator.platform` still reads MacIntel, so auto-attach
 * adds nothing and is not used. No page-JS getter is installed, so identity stays undetectable by getter
 * inspection; the worker platform gap stays open and is reported. Service workers are blocked by the pool.
 */
export async function applyIdentity({ cdp, identity }: ApplyIdentityParams): Promise<void> {
  const { clientHints } = identity;
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: identity.userAgent,
    acceptLanguage: identity.acceptLanguage,
    platform: identity.navigatorPlatform,
    userAgentMetadata: {
      brands: clientHints.brands,
      fullVersionList: clientHints.fullVersionList,
      platform: clientHints.platform,
      platformVersion: clientHints.platformVersion,
      architecture: clientHints.architecture,
      model: clientHints.model,
      mobile: clientHints.mobile,
      bitness: clientHints.bitness,
      wow64: clientHints.wow64,
      // Not in the P3 contract (see p6-handoff.md). Chrome itself reports Desktop/Mobile from the same flag.
      formFactors: [clientHints.mobile ? "Mobile" : "Desktop"],
    },
  });
}

/**
 * The identity values are pinned to one Chrome major. Claiming 158 on a different engine would be a silent
 * lie about the browser, so a mismatch is returned as a reason and the session is blocked.
 */
export function identityEngineMismatch({ identity, browserVersion }: IdentityEngineCheckParams): string | null {
  const claimed = identity.clientHints.fullVersionList.find((entry) => entry.brand === "Google Chrome")?.version;
  if (claimed === undefined) {
    return null;
  }
  const claimedMajor = claimed.split(".")[0];
  const runningMajor = browserVersion.split(".")[0];
  return claimedMajor === runningMajor
    ? null
    : `identity claims Chrome ${claimed} but the engine is ${browserVersion}; update compat/profiles-compat.ts from a same-major baseline`;
}
