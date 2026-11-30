import type { CDPSession, Page } from "playwright";
import type { ProfileFonts } from "@sentra/contracts";

/** A named family the target OS resolves to another installed face (Windows `FontSubstitutes`, Segoe UI substitute). */
export interface FontFamilyAlias {
  family: string;
  weight: "400" | "700";
  /** `local()` names tried in order: full name, then PostScript name. */
  localNames: string[];
}

export interface ApplyFontsParams {
  cdp: CDPSession;
  fonts: ProfileFonts;
  aliases: readonly FontFamilyAlias[];
}

export interface VerifyFamiliesParams {
  page: Page;
  cdp: CDPSession;
  families: readonly string[];
}

/** What the fonts axis could and could not apply on this host. */
export interface FontsApplied {
  applied: string;
  /** Requested generic mappings Chrome offers no control for on this host. */
  notApplied: string[];
}

/** Isolated world, so the alias code is never visible to or callable from the page's own scripts. */
const ALIAS_WORLD = "sentra-compat-fonts";

function aliasSource(aliases: readonly FontFamilyAlias[]): string {
  const faces = aliases.map((alias) => ({
    family: alias.family,
    weight: alias.weight,
    source: alias.localNames.map((name) => `local(${JSON.stringify(name)})`).join(", "),
  }));
  return `(() => { if (typeof FontFace !== "function" || !document.fonts) return; for (const face of ${JSON.stringify(faces)}) { const font = new FontFace(face.family, face.source, { weight: face.weight }); document.fonts.add(font); font.load().catch(() => undefined); } })();`;
}

/**
 * Maps the generic families with `Page.setFontFamilies` and registers the named-family aliases for every new
 * document of this page target. Must run before the first navigation.
 *
 * `system-ui` has no `Page.setFontFamilies` key, ignores `@font-face` (CSS generic keyword) and ignores
 * `--system-font-family` on macOS (P6 spike, Chrome for Testing 158), so it is reported as not applied.
 * The aliases are `FontFace` objects added from an isolated world: page-detectable through `document.fonts`
 * (size and iteration), never through the DOM, style sheets or the page's globals.
 */
export async function applyFonts({ cdp, fonts, aliases }: ApplyFontsParams): Promise<FontsApplied> {
  const { genericFamilies } = fonts;
  await cdp.send("Page.setFontFamilies", {
    fontFamilies: {
      standard: genericFamilies.standard,
      sansSerif: genericFamilies.sansSerif,
      serif: genericFamilies.serif,
      fixed: genericFamilies.monospace,
    },
  });
  if (aliases.length > 0) {
    await cdp.send("Page.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: aliasSource(aliases), worldName: ALIAS_WORLD });
  }
  const aliasText = [...new Set(aliases.map((alias) => `${alias.family} -> ${alias.localNames[0]}`))].join(", ");
  return {
    applied: `generic standard/serif ${genericFamilies.standard}/${genericFamilies.serif}, sans-serif ${genericFamilies.sansSerif}, monospace ${genericFamilies.monospace}${aliasText === "" ? "" : `; aliases ${aliasText} (FontFace, detectable via document.fonts)`}`,
    notApplied: [`system-ui -> ${genericFamilies.systemUi} (no Chrome control on this host)`],
  };
}

/**
 * Renders one sample per family on the page and asks Chrome which platform face it used. A family is missing
 * when the face Chrome picked has another family name. Returns the missing families; the caller blocks.
 */
export async function missingFontFamilies({ page, cdp, families }: VerifyFamiliesParams): Promise<string[]> {
  if (families.length === 0) {
    return [];
  }
  const samples = families
    .map((family, index) => `<span id="sentra-font-${index}" style="font-family: &quot;${family.replaceAll('"', '')}&quot;, 'Sentra No Such Family'">Hamburgefontsiv</span>`)
    .join("");
  await page.setContent(`<!doctype html><body>${samples}</body>`);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  try {
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const missing: string[] = [];
    for (const [index, family] of families.entries()) {
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: `#sentra-font-${index}` });
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
      const used = fonts[0]?.familyName ?? "";
      if (used.toLowerCase() !== family.toLowerCase()) {
        missing.push(`${family} (rendered with ${used === "" ? "nothing" : used})`);
      }
    }
    return missing;
  } finally {
    await cdp.send("CSS.disable").catch(() => undefined);
    await cdp.send("DOM.disable").catch(() => undefined);
  }
}
