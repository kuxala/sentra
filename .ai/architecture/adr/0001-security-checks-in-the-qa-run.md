# ADR: security checks run alongside QA, and the model is a fallback not the detector

- Status: proposed. Does not change `.ai/architecture/README.md` until accepted; the `Agents` row currently
  decides "No security or performance agents", which this ADR would replace.
- Date: 2026-11-28
- Context: security findings are wanted from the same run as functional QA, on the same screens, without a
  separate product. The cheap arms already beat the model on everything visible in text, so the split between
  deterministic checks and a vision model has to be decided before any of it reaches `apps/` or `packages/`.
- Decision: a security pass is a fourth concern inside the existing run, not a new agent type and not a separate
  product. It runs deterministic checks first over the DOM, accessibility tree and HTTP response, and calls a
  vision model only for findings that are genuinely visual or ambiguous. A security finding is only reported
  with evidence attached, and is reported in its own section, never mixed into the functional bug counts.
- Alternatives considered:
  - **Separate security product or agent.** Rejected for now: a fourth agent multiplies browser and model cost,
    and the measured data does not support a model-first detector. Revisit if security becomes the product.
  - **Model-first (VLM reads every screen and returns a verdict).** Rejected: the untuned 4B flagged a finding on
    **26/26 clean pages** (`~/dev/personal/sentra-ml/runs/security_eval_model/`), and the same findings that a regex already gets are
    what it gets wrong. A model that cannot stay quiet on a clean page is not an auditor.
  - **Deterministic checks only.** Rejected as the whole answer: the regex floor missed exactly the two visual
    cases, blank screen and stuck spinner (`~/dev/personal/sentra-ml/runs/security_eval_v1/`). A visual fallback is required.
  - **One combined JSON with verdict, OWASP, bbox and confidence.** Rejected: `confidence` is unlearnable as a
    target, a single `owasp` field cannot express multi-label screens, and a bbox output breaks comparability
    with the existing point-grading model (`venus2b_ft`, 67.7% on the click eval).
- Consequences:
  - `packages/contracts` gains a security finding shape (OWASP code, closed weakness type, evidence selector or
    point, screenshot, role, URL, HTTP status). It is additive; no existing run shape changes.
  - The report gains a security section with its own totals. A security finding never counts as a functional bug,
    and a clean-page false positive is tracked as a metric, not ignored.
  - The model never sees the label catalog, and page text stays untrusted data. The catalog is the planted-bug
    manifest, kept out of any folder an evaluated agent reads.
  - Authorization claims are not made from pixels. A01/A07 findings require the role and the response status or
    body as evidence; the screenshot alone is never sufficient.
  - Cost: deterministic checks are free. The classifier is 6.7 s per screen on an M3 (MEASURED, n=46), the 2B
    locator 2.8 s per finding (MEASURED, n=22); both are worse than the floor, which is why the fallback is
    scoped to visual cases instead of every screen.
  - Scope starts at A10 and A02. A01, A06 and A07 stay out until a role-pair or before/after capture exists,
    because they cannot be labelled from one screenshot.
- Migration/rollback: the whole pass lives behind one flag in the run input. Turning the flag off returns the run
  to the current behavior. The research code stays in `~/dev/personal/sentra-ml/step7_security/` and does not move into the product
  until the evidence below holds. Deleting `~/dev/personal/sentra-ml/step7_security/` rolls back the experiment with no effect on the
  product.
- Evidence to revisit:
  - Clean-page false-positive rate must stay below the floor's (currently 0/26) or the fallback is a net loss.
  - Per-type precision must be measured on unseen variants, never on training rows: the current 20 positives are
    a harness, not a benchmark.
  - Revisit if a trained small model beats the floor on visual cases by a margin that survives its CIs, and keeps
    the clean-page rate at 26/26.
  - Revisit the "no security agents" line once A01 and A07 have role-pair data and the finding shape is in
    contracts; until then this ADR changes research scope, not the agent list.
