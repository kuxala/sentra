# Compat fonts

`SentraLayoutSans-Regular.ttf`, `SentraLayoutSans-Bold.ttf`: the Segoe UI substitute for `windows-chrome`.

- Source: Selawik Regular / Bold 1.01 (`selawk.ttf` SHA256 `e9d98518…ee1c`, `selawkb.ttf` SHA256 `f0db5e17…904`), Microsoft, SIL Open Font License 1.1 (`OFL.txt`), Reserved Font Name "Selawik". Redistribution of a modified version is allowed under a different name, hence "Sentra Layout Sans".
- Change: `hhea` ascender/descender set to OS/2 `usWinAscent`/`-usWinDescent` (2027/-431 -> 2210/-514, lineGap 0 kept), the E9 patch; glyphs and advances unchanged. Built with `sentra-fidelity/tools/patch-metrics.py` (fontTools 4.60.1):
  `python3 patch-metrics.py selawk.ttf SentraLayoutSans-Regular.ttf --family "Sentra Layout Sans"` (same for `selawkb.ttf`).
- Output SHA256: Regular `4b6c815f…188d`, Bold `2c82eb27…989`.
- Install user-level (index question 6): `cp apps/runner/src/browser/compat/fonts/*.ttf ~/Library/Fonts/`. The runner checks presence at session open and blocks if missing.

No Microsoft font is committed. Arial, Times New Roman and Courier New come with macOS.
