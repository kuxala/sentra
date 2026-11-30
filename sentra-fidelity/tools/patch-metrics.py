#!/usr/bin/env python3
"""Patch Windows legacy line metrics into hhea, preserving advances and glyphs.

Adapted from feat/windows-layout-20261128 (sentra-fidelity/tools/patch-metrics.py). E9: Windows Chrome
reads OS/2 usWinAscent/usWinDescent (plus hhea lineGap) where macOS and Linux read hhea. Copying the
usWin values into hhea makes a macOS host lay out the line box the way Windows does. Fonts with
USE_TYPO_METRICS stay byte-identical. The style-aware rename keeps nameID 2 (Regular/Bold) so a family
with several weights stays one family.

Used once to build apps/runner/src/browser/compat/fonts/*.ttf from Selawik (OFL 1.1, Reserved Font
Name "Selawik", so the derivative is renamed). Requires fontTools (tested with 4.60.1).

  python3 patch-metrics.py selawk.ttf SentraLayoutSans-Regular.ttf --family "Sentra Layout Sans"
"""
import argparse
import hashlib
import json
from pathlib import Path
from fontTools.ttLib import TTFont


def patch(source, destination, family=None):
    source, destination = Path(source), Path(destination)
    original = source.read_bytes()
    font = TTFont(source, recalcTimestamp=False)
    result = {"sha256": hashlib.sha256(original).hexdigest(), "status": "unchanged"}
    changed = False
    try:
        if "OS/2" not in font or "hhea" not in font:
            result["reason"] = "missing metrics tables"
        elif font["OS/2"].fsSelection & (1 << 7):
            result["reason"] = "USE_TYPO_METRICS: native typo metrics preserved"
        else:
            os2, hhea = font["OS/2"], font["hhea"]
            target = (os2.usWinAscent, -os2.usWinDescent)
            result["before"] = [hhea.ascent, hhea.descent, hhea.lineGap]
            result["after"] = [*target, hhea.lineGap]
            if (hhea.ascent, hhea.descent) != target:
                hhea.ascent, hhea.descent = target
                changed = True
            result["reason"] = "legacy Windows metrics" if changed else "metrics already agree"
        # OFL derivatives must not retain any reserved family name.
        if family:
            if not family.isascii() or not family.replace(" ", "").isalnum():
                raise ValueError("Family must contain ASCII letters, numbers and spaces")
            names = font["name"]
            style = names.getDebugName(2) or "Regular"
            full = family if style == "Regular" else f"{family} {style}"
            values = {1: family, 3: f"{family} {style}", 4: full, 6: f"{family.replace(' ', '')}-{style}", 16: family, 17: style, 18: full, 21: family}
            for record in list(names.names):
                value = values.get(record.nameID)
                if value is not None and record.toUnicode() != value:
                    names.setName(value, record.nameID, record.platformID, record.platEncID, record.langID)
                    changed = True
        destination.parent.mkdir(parents=True, exist_ok=True)
        if changed:
            font.save(destination, reorderTables=False)
            result["status"] = "patched"
        else:
            destination.write_bytes(original)
        result["outputSha256"] = hashlib.sha256(destination.read_bytes()).hexdigest()
        return result
    finally:
        font.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source")
    parser.add_argument("destination")
    parser.add_argument("--family")
    args = parser.parse_args()
    print(json.dumps(patch(args.source, args.destination, args.family)))
