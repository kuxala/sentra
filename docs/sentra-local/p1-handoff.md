# P1 handoff

## Fidelity before-reference

Source: deleted `sentra-fidelity/reports/{windows-profile-reference,windows-suite28}/report.json`.
Both: Chrome major 158 (baseline versions 158.0.8127.89 / 158.0.8127.88), actual host macOS (arm64 MacBook, macOS 26.6), baseline OS windows (`reference-baselines/windows/158.0.8127.89`).

| Category | windows-profile-reference | windows-suite28 |
|---|---|---|
| layout | 262/276 (94.9%) | 282/299 (94.3%) |
| text | 18/24 (75.0%) | 18/24 (75.0%) |
| pixels | 26/26 (100%) | 28/28 (100%) |
| identity | 24/24 (100%) | 24/24 (100%) |
| input | 28/36 (77.8%) | 29/43 (67.4%) |

windows-suite28: 39 mismatches, 39 not-simulable.
