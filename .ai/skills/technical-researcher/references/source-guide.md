# Where each kind of claim is authoritatively documented

For each claim type: the primary source, then the traps.

## Contents
1. Version and platform compatibility
2. API or library capability
3. Limits and quotas
4. Pricing
5. Hardware requirements and performance
6. Licence and terms
7. Project health
8. Papers and research claims
9. Source tiers at a glance

## 1. Version and platform compatibility
- **Primary**: the package's own metadata for the exact version (`engines`, `peerDependencies`, `requires_python`, `requires_dist`), the release notes or changelog, the published build artefacts (which wheels, binaries or container architectures exist), the compatibility matrix in the docs.
- **Traps**: docs for "latest" read while the project pins an older major; a peer-dependency range that allows a version nobody tested; a feature that exists but only on some platforms (Linux only, x86 only, GPU only); "supports Python 3.x" with no wheel for that version and platform, so it compiles from source or fails.
- Two libraries working together is settled by a stated dependency range, an official integration page, or a run - not by both being popular.

## 2. API or library capability
- **Primary**: the API reference or OpenAPI spec for the pinned version; the source code; official examples; the changelog entry that introduced the feature (gives the minimum version).
- **Traps**: features in beta, preview or behind a flag or plan tier; parameters accepted but ignored on some models or backends; a blog post describing an API that was later renamed; an SDK lagging behind the HTTP API.
- State the minimum version and any flag needed. If only a third party shows it working, it is Reported.

## 3. Limits and quotas
- **Primary**: the limits, quotas or "known limitations" page; the source (constants and validation code); maintainer answers in issues.
- **Traps**: defaults versus hard caps; limits that differ by index type, tier, region or model; soft limits raised only on request; a limit lifted in a newer version than the one in use.
- Always look for the limit - docs advertise features and bury ceilings.

## 4. Pricing
- **Primary**: the vendor's own pricing page, read today. Record date, region, tier and unit (per 1M input tokens, per GB-month, per vCPU-hour).
- **Traps**: aggregator and comparison sites that are stale or disagree; input and output priced separately; free tiers with rate limits that rule out the use case; minimum commitments, egress, storage and idle charges that dominate small workloads; prices that differ for batch, cached or provisioned usage.
- Turn list prices into the user's cost with their own volume, and label it an Estimate with the arithmetic shown.

## 5. Hardware requirements and performance
- **Primary**: the vendor's stated requirements; a reproducible benchmark that publishes hardware, version, settings and method; a measurement on the user's machine.
- **Traps**: minimum requirements that run but are unusable; numbers from different hardware, quantisation, batch size, context length or driver version; vendor benchmarks choosing the flattering configuration; memory figures for the weights alone, without runtime overhead.
- Performance on the user's hardware is an Estimate until measured there. Give the one command that measures it.

## 6. Licence and terms
- **Primary**: the LICENSE file in the repository at the version used; the model or dataset card's licence field; the service's terms of use.
- **Traps**: licence changed between versions; "open" weights under a non-commercial or acceptable-use licence; a permissive code licence with restrictively licensed weights or data; gated downloads; terms forbidding the intended use (competing products, certain industries).
- Report what the licence says; do not give a legal opinion. Flag it when commercial use is unclear.

## 7. Project health
- **Primary**: repository metadata: last release date, last commit, archived flag, open versus closed issue trend, number of maintainers, release cadence, security advisories.
- **Traps**: star counts (popularity, not maintenance); a busy repo whose releases stopped; a fork that is the real active project; one-maintainer projects on the critical path.

## 8. Papers and research claims
- **Primary**: the paper itself - method, evaluation setup, tables, limitations section - and its released code and data.
- **Traps**: abstracts and press coverage overstating the result; results on benchmarks unlike the user's task; baselines that are weak or untuned; no released code, so the claim is unreproduced; preprints never peer-reviewed or later revised (check for a newer version); "state of the art" at a publication date long past.
- Report what was measured, on what, against what, and whether anyone reproduced it. A paper's claim is Reported unless independently reproduced.

## 9. Source tiers at a glance
| Tier | Examples | Use as |
|---|---|---|
| Primary | Official docs for the pinned version, changelog, source, registry metadata, spec, the paper, vendor pricing page, your own run | Basis for Verified |
| Secondary | Maintainer comments, reproducible third-party benchmarks, official forum answers, conference talks by the authors | Reported; good for limits and intent |
| Tertiary | Blogs, tutorials, aggregators, Q&A sites, social posts, model memory | Leads to follow up; never the sole basis of a claim |

Recency matters most for pricing, limits, model availability and fast-moving SDKs. For stable specifications an older primary source is still authoritative. Judge a source by whether it describes the version in use, not by its age alone.
