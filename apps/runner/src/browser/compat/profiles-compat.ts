import type { BrowserProfile, ProfileFonts, ProfileIdentity, ProfileInput } from "@sentra/contracts";
import type { FontFamilyAlias } from "./fonts";

/** The axes a compat profile adds on top of the base definition in `profiles.ts`. */
export interface CompatProfileAxes {
  id: "windows-chrome" | "android-chrome";
  screen: BrowserProfile["screen"];
  identity: ProfileIdentity;
  fonts?: ProfileFonts;
  input?: ProfileInput;
  scrollbar: NonNullable<BrowserProfile["scrollbar"]>;
  browserChannel: "chrome";
}

/**
 * Identity copied verbatim from the genuine Windows reference baseline
 * `sentra-fidelity/reference-baselines/windows/158.0.8127.89/run.json` (identity-user-agent, identity-platform,
 * identity-client-hints). Not tuned. `formFactors: ["Desktop"]` there is derived from `mobile` in
 * `identity.ts`. Locale, Accept-Language and timezone are not in that baseline: en-US / UTC are the GitHub
 * Windows runner defaults and are declared, not measured. Viewport 1280x900 @1x is the baseline's capture size.
 */
const WINDOWS_IDENTITY: ProfileIdentity = {
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.0.0 Safari/537.36",
  navigatorPlatform: "Win32",
  clientHints: {
    brands: [
      { brand: "Chromium", version: "158" },
      { brand: "Not.A/Brand", version: "24" },
      { brand: "Google Chrome", version: "158" },
    ],
    fullVersionList: [
      { brand: "Chromium", version: "158.0.8127.89" },
      { brand: "Not.A/Brand", version: "24.0.0.0" },
      { brand: "Google Chrome", version: "158.0.8127.89" },
    ],
    platform: "Windows",
    platformVersion: "19.0.0",
    architecture: "x86",
    model: "",
    mobile: false,
    bitness: "64",
    wow64: false,
  },
  locale: "en-US",
  timezone: "UTC",
  acceptLanguage: "en-US",
};

/**
 * Windows Chrome defaults where a macOS host can match them: Times New Roman / Arial, and Courier New for
 * monospace because Consolas is not on macOS. `system-ui` and Segoe UI resolve to Segoe UI on Windows; the
 * substitute is the metric-patched Selawik in `compat/fonts/` ("Sentra Layout Sans", OFL 1.1), installed
 * user-level in `~/Library/Fonts`. Arial, Times New Roman and Courier New ship with macOS.
 */
const WINDOWS_FONTS: ProfileFonts = {
  genericFamilies: {
    standard: "Times New Roman",
    sansSerif: "Arial",
    serif: "Times New Roman",
    monospace: "Courier New",
    systemUi: "Segoe UI",
  },
  requiredLocalFamilies: ["Arial", "Times New Roman", "Courier New", "Sentra Layout Sans"],
};

const WINDOWS_INPUT: ProfileInput = {
  primaryModifier: "control",
  editingCommands: { selectAll: "selectAll", copy: "copy", paste: "paste", cut: "cut" },
};

/**
 * Named families Windows resolves to another face. `Helvetica -> Arial` is a default Windows `FontSubstitutes`
 * entry; `Segoe UI` is the Windows UI face, served here by its substitute. Not in the P3 fonts axis, so not
 * covered by the profile hash (see p6-handoff.md).
 */
export const WINDOWS_FONT_ALIASES: readonly FontFamilyAlias[] = [
  { family: "Helvetica", weight: "400", localNames: ["Arial", "ArialMT"] },
  { family: "Helvetica", weight: "700", localNames: ["Arial Bold", "Arial-BoldMT"] },
  { family: "Segoe UI", weight: "400", localNames: ["Sentra Layout Sans", "SentraLayoutSans-Regular"] },
  { family: "Segoe UI", weight: "700", localNames: ["Sentra Layout Sans Bold", "SentraLayoutSans-Bold"] },
];

/**
 * Representative Chrome-on-Android identity, NOT captured from a device (index question 3: no Android
 * baseline). The UA follows Chrome's reduced Android format (`Linux; Android 10; K`). Model, platform version
 * and `navigator.platform` are declared values; android-chrome is accepted on identity read-back and touch only.
 * Screen follows `mobile-layout`.
 */
const ANDROID_IDENTITY: ProfileIdentity = {
  userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36",
  navigatorPlatform: "Linux armv8l",
  clientHints: {
    brands: [
      { brand: "Chromium", version: "158" },
      { brand: "Not.A/Brand", version: "24" },
      { brand: "Google Chrome", version: "158" },
    ],
    fullVersionList: [
      { brand: "Chromium", version: "158.0.8127.89" },
      { brand: "Not.A/Brand", version: "24.0.0.0" },
      { brand: "Google Chrome", version: "158.0.8127.89" },
    ],
    platform: "Android",
    platformVersion: "14.0.0",
    architecture: "",
    model: "Pixel 8",
    mobile: true,
    bitness: "",
    wow64: false,
  },
  locale: "en-US",
  timezone: "UTC",
  acceptLanguage: "en-US",
};

export const COMPAT_PROFILE_AXES: readonly CompatProfileAxes[] = [
  {
    id: "windows-chrome",
    screen: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, touch: false, input: "mouse" },
    identity: WINDOWS_IDENTITY,
    fonts: WINDOWS_FONTS,
    input: WINDOWS_INPUT,
    scrollbar: "classic",
    browserChannel: "chrome",
  },
  {
    id: "android-chrome",
    screen: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, touch: true, input: "touch" },
    identity: ANDROID_IDENTITY,
    scrollbar: "overlay",
    browserChannel: "chrome",
  },
];

/** Named-family aliases for a profile id. Only windows-chrome has any. */
export function fontAliasesFor(profileId: string): readonly FontFamilyAlias[] {
  return profileId === "windows-chrome" ? WINDOWS_FONT_ALIASES : [];
}
