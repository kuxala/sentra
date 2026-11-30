import type { BrowserContextOptions, CDPSession, Page } from "playwright";
import type { BrowserProfile, ConditionSettingRecord } from "@sentra/contracts";
import type { BrowserChannel } from "../local-browser";
import { applyFonts, missingFontFamilies } from "./fonts";
import { applyIdentity, identityEngineMismatch } from "./identity";
import { measureScrollbarGutter, scrollbarLaunchOptions, showsScrollbars } from "./scrollbar";

/**
 * Compat entry point (P6). The pool and execution session call it for runner sessions; `sentra-fidelity
 * --via-runner` calls the same functions through `@sentra/runner/public`, so the scorer measures this code.
 */

/** How the browser for a profile must be launched. Profiles without compat axes get `null` (pool default). */
export interface CompatLaunch {
  channel: BrowserChannel;
  showScrollbars: boolean;
  args: string[];
  ignoreDefaultArgs: string[];
  /** Pool key: one browser per distinct launch. */
  key: string;
}

export interface ApplyCompatParams {
  cdp: CDPSession;
  profile: BrowserProfile;
}

export interface VerifyCompatParams extends ApplyCompatParams {
  page: Page;
  browserVersion: string;
  /** What the launch actually does; defaults to the profile's axis. The fidelity bridge passes a forced launch. */
  launchShowsScrollbars?: boolean | undefined;
}

export type CompatAxis = Extract<ConditionSettingRecord["axis"], "identity" | "fonts" | "input" | "scrollbar">;

/** One compat axis as applied on this page target: what took effect and what has no control on this host. */
export interface CompatAxisResult {
  axis: CompatAxis;
  requested: string;
  applied: string;
  notApplied: string[];
}

/** Applied, not applied (no control on this host) and page-detectable pieces, for the run record. */
export interface CompatSummary {
  applied: string[];
  notApplied: string[];
  detectable: string[];
  /** The same applied / not-applied pieces per axis, for the session's condition records. */
  axes: CompatAxisResult[];
}

export type CompatVerification =
  | { status: "verified"; readBack: string[] }
  | { status: "blocked"; reason: string };

export function hasCompatAxes(profile: BrowserProfile): boolean {
  return profile.identity !== undefined || profile.fonts !== undefined || profile.input !== undefined || profile.scrollbar !== undefined || profile.browserChannel === "chrome";
}

export function compatLaunchFor(profile: BrowserProfile): CompatLaunch | null {
  if (!hasCompatAxes(profile)) {
    return null;
  }
  const channel: BrowserChannel = profile.browserChannel === "chrome" ? "chrome" : "chromium";
  const showScrollbars = showsScrollbars(profile.scrollbar);
  const options = scrollbarLaunchOptions(profile.scrollbar);
  return { channel, showScrollbars, ...options, key: `${channel}:${profile.scrollbar ?? "default"}-scrollbars` };
}

/** Context-wide identity pieces Playwright applies to every page and worker: locale and timezone. */
export function compatContextOptions(profile: BrowserProfile): BrowserContextOptions {
  return profile.identity === undefined ? {} : { locale: profile.identity.locale, timezoneId: profile.identity.timezone };
}

/** Per page target, before its first navigation: identity override, generic fonts and family aliases. */
export async function applyCompatToPage({ cdp, profile }: ApplyCompatParams): Promise<CompatSummary> {
  const summary: CompatSummary = { applied: [], notApplied: [], detectable: [], axes: [] };
  const record = (result: CompatAxisResult): void => {
    summary.axes.push(result);
    summary.applied.push(`${result.axis}: ${result.applied}`);
    summary.notApplied.push(...result.notApplied.map((item) => `${result.axis}: ${item}`));
  };
  if (profile.identity !== undefined) {
    const { identity } = profile;
    await applyIdentity({ cdp, identity });
    record({
      axis: "identity",
      requested: `${identity.clientHints.platform} ${identity.navigatorPlatform} ${identity.clientHints.formFactors.join("/")}, ${identity.locale} ${identity.timezone}`,
      applied: `${identity.clientHints.platform} ${identity.navigatorPlatform}, UA and client hints via CDP`,
      notApplied: ["dedicated-worker navigator.platform keeps the host value"],
    });
  }
  if (profile.fonts !== undefined) {
    const { genericFamilies, familyAliases = [] } = profile.fonts;
    const aliasFamilies = [...new Set(familyAliases.map((alias) => alias.family))];
    const fonts = await applyFonts({ cdp, fonts: profile.fonts });
    record({
      axis: "fonts",
      requested: `standard ${genericFamilies.standard}, sans-serif ${genericFamilies.sansSerif}, serif ${genericFamilies.serif}, monospace ${genericFamilies.monospace}, system-ui ${genericFamilies.systemUi}${aliasFamilies.length === 0 ? "" : `; aliases ${aliasFamilies.join(", ")}`}`,
      applied: fonts.applied,
      notApplied: fonts.notApplied,
    });
    if (familyAliases.length > 0) {
      summary.detectable.push(`fonts: ${familyAliases.length} alias FontFace entries in document.fonts`);
    }
  }
  if (profile.input !== undefined) {
    record({
      axis: "input",
      requested: `primary modifier ${profile.input.primaryModifier}`,
      applied: `primary modifier ${profile.input.primaryModifier}, editing commands via CDP key events`,
      notApplied: [],
    });
  }
  if (profile.scrollbar !== undefined) {
    record({ axis: "scrollbar", requested: profile.scrollbar, applied: `${profile.scrollbar} (launch-level)`, notApplied: [] });
  }
  return summary;
}

/**
 * Session-open checks on the primary page (it navigates the page to blank content): engine major against the
 * identity, required local families present, identity and scrollbar gutter read back. Any failure blocks.
 */
export async function verifyCompat({ page, cdp, profile, browserVersion, launchShowsScrollbars }: VerifyCompatParams): Promise<CompatVerification> {
  const readBack: string[] = [];
  if (profile.identity !== undefined) {
    const mismatch = identityEngineMismatch({ identity: profile.identity, browserVersion });
    if (mismatch !== null) {
      return { status: "blocked", reason: mismatch };
    }
    const seen = await page.evaluate(() => ({ userAgent: navigator.userAgent, platform: navigator.platform }));
    if (seen.userAgent !== profile.identity.userAgent || seen.platform !== profile.identity.navigatorPlatform) {
      return { status: "blocked", reason: `identity read back ${seen.platform} / ${seen.userAgent}` };
    }
    readBack.push(`identity ${seen.platform}`);
  }
  if (profile.fonts !== undefined) {
    const missing = await missingFontFamilies({ page, cdp, families: profile.fonts.requiredLocalFamilies });
    if (missing.length > 0) {
      return { status: "blocked", reason: `required local font families missing: ${missing.join("; ")}` };
    }
    readBack.push(`fonts ${profile.fonts.requiredLocalFamilies.length} required families present`);
  }
  if (profile.scrollbar !== undefined) {
    const gutter = await measureScrollbarGutter(page);
    const expectsGutter = launchShowsScrollbars ?? showsScrollbars(profile.scrollbar);
    if (expectsGutter !== gutter > 0) {
      return { status: "blocked", reason: `scrollbar ${profile.scrollbar} expected ${expectsGutter ? "a classic gutter" : "no gutter"}, measured ${gutter} px` };
    }
    readBack.push(`scrollbar gutter ${gutter} px`);
  }
  return { status: "verified", readBack };
}
