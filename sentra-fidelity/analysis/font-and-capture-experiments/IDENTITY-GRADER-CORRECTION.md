# Identity gate v3: fix a criterion disproved by genuine controls

The supplemental v2 gate incorrectly required an HTTP `sec-ch-ua-platform` header from every worker. Genuine Windows and macOS omit it on dedicated, shared and service-worker fetches. Their raw extended captures therefore scored only 5/8 under that invalid criterion. The workflow also incorrectly replaced a nonzero exitCode with process.exit(0); that exit handling is corrected.

No baseline or threshold is edited. V3 compares the actual per-surface header presence/value from unchanged genuine captures, rather than treating an absent optional header as contradictory. UA, navigator.platform, all requested client-hint values remain exact. A present contradictory header fails; a profile-added header where the genuine surface omits it also fails. The policy is derived from genuine controls, not selected to favor profile results.

Consequences: E8b's service-worker API values remain wrong. E8c already matches the real post-startup values, including omitted worker platform headers. E8d/e actually introduce headers absent from the target, so their earlier 7/8 counts are invalid and must not be called improved fidelity. Browser-root Fetch E8f is not executed because it would pursue the wrong behavior.

E8r freshly validates the E8c mechanism under V3, with fixed Windows font/hinting choices and constraint-corrected Mac E7r aliases. Original failed gates, raw header values and automatic sealed held-out files remain retained. No held-out font/layout result has been viewed or used to select these corrections. Post-startup coherence still does not guarantee identity before service-worker initialization or defeat descriptor-based spoof detection.
