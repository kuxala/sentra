---
name: prd-writing
description: Create or revise product/business requirements markdown docs for the product features. Use when the user wants a PRD, feature doc, or business requirements doc in the repo's preferred style.
---

# PRD Writing

Write the shortest PRD that lets a developer understand the complete intended behavior without reading the chat or guessing product decisions. Default path: `docs/features/<feature-slug>-prd.md`, unless the user specifies another.

Check relevant context and docs/code. Ask only about gaps or UX flaws that materially change scope or behavior: at most 3 questions at a time, with options when useful. Never invent business rules. If asked to draft with gaps, mark them in the affected requirement.

After the title, use exactly two sections:

1. **Feature Purpose** — 1–2 sentences: who benefits, what becomes possible, and why.
2. **List of Features** — flat bullets in user-flow order. Each is a short paragraph describing one capability and its exact rules: who does what, where or when, and what happens. Include relevant conditions, limits, calculations, permissions, defaults, and exceptional states beside the behavior they govern. No repeated overview or separate requirements section.

Use plain, literal prose and complete sentences. Name actors and objects, use consistent terms, and connect conditions to outcomes. Replace vague phrases such as “manage” or “handle appropriately” with observable behavior. Include exact UI copy only when wording is a requirement.

Aim for one screen for a small feature; necessary behavior determines length. Cut repetition, background, speculative edge cases, and filler. Preserve implementation-critical facts and readable prose. Omit architecture, API/database design, engineering tasks, rollout plans, and separate acceptance criteria unless requested.

Before saving, read as a developer unfamiliar with the discussion: can they understand the full task without guessing? Resolve gaps, then remove every unnecessary sentence.
