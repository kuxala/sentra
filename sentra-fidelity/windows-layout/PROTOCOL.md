# Windows-layout measurement registration

Registered before reading new genuine Windows results. No tuning on held-out.

- Linux Docker amd64 only. Base Node image digest and Chrome 158.0.8127.88 package checksum pinned in Dockerfile. Native CI uses the same Chrome version on genuine windows-latest. Record OS, architecture, actual Chrome version, launch arguments, image ID and source revision in captures.
- Full frozen v2 suite, split.json and probe files unchanged. Score tuning and heldOut separately using the existing one CSS-pixel box/text tolerance and exact line counts. No pixels scored and no calibrated pixel thresholds changed.
- Eight original OFL fonts are a separate webfonts set, never pooled with existing denominators. At least four hhea/win disagreements required before capture. A ninth, renamed OFL derivative with distinct hhea, win, and typo metrics tests USE_TYPO_METRICS; report separately.
- Stock is the original pinned v2 Linux image with its ordinary default fonts. Candidate is windows-layout with Microsoft core fonts, renamed Selawik and HTTP font patching. This compares the whole proposed layer, not metric-only causal attribution.
- Two fresh genuine Windows repetitions: repeat-0 reference, repeat-1 real-vs-real ceiling. These are new reference artifacts; existing baselines and thresholds remain untouched.
- No assumptions about USE_TYPO_METRICS. Initial implementation is explicit unsupported/byte no-op. Only implement a rule after Windows CI measurements of the distinct-metrics control; record the result and justification.
- Save every layout/text mismatch with reference and actual values. Missing requested fonts and native controls are known limitations. A cause is a hypothesis unless isolated by intervention or a specifically measured metric difference; report unknowns rather than inventing explanations.
- Web-font capture must prove the font actually loaded using CSS.getPlatformFontsForNode; a font load error is infrastructure failure, not layout pass.
