# Sentra architecture

v0: basics only. **Decided** is agreed. **Open** is deliberately undecided: do not assume an answer, ask or propose one. Add a section here when a decision lands, and an ADR (`.ai/templates/adr.md`) when the reason is not obvious.

## Loop

find → collect evidence → reproduce → root cause → fix → verify

A run takes a local repo path, the app's URL and its start command (`RunInput` in `packages/contracts`).

## Decided

| Area | Decision | Why |
|---|---|---|
| Entry point | `/sentra` inside a Claude Code session orchestrates the whole run (`.ai/skills/sentra`). The dashboard and the API are optional viewers | No infrastructure for the developer to run; the session already has agents, worktrees and a browser |
| Report | One local HTML file built by the `qa-run-report` script from findings tables, screenshots and bug notes | Same output every run; counts come from the tables, not from agent summaries |
| Input | Local repo and a locally running app. No GitHub connection, no PR trigger | Weekend scope. A PR trigger later only has to produce the same `RunInput` |
| Git | Local git is still required: a fix is applied in a `git worktree` and the app is started from it on another port | Verification needs the patched app running next to the original |
| Runtime | The pipeline runs in Docker Compose. The model server sits outside Compose and is reached by URL | Containers on macOS get no GPU |
| Models | Self-hosted small model for browser steps. Claude API only for low-cost confirmation of findings and for writing fixes. **Under review:** inside a `/sentra` session Claude drives the browser steps too; see Open | The cost of a run is the LLM, not the browsers (root `README.md`, sections 3 and 4) |
| Agents | Functional and exploratory agents. Visual is a deterministic check. No security or performance agents | Depth of the loop matters more than the number of agent types |
| Isolation | One browser context per agent. One app instance per worktree and port. No VMs | 38 MB per agent in the VPS bench; the VPS has no KVM |
| Verification | Deterministic: the recorded repro fails before the patch and passes after it | Cheaper and more credible than a second model's opinion |
| Live view | One screenshot per step, no continuous video | Video costs 35–60% of throughput |
| Metrics | Every step records model, tokens, cost and duration (`StepMetrics`) | Cannot be added after the fact |
| Front end | Built first, in `apps/main-fe`: React, Vite, Tailwind 4. It runs on JSON mocks that are parsed with the contract schemas | The team starts with the UI; JSON files keep mocking simple and cannot drift from the contracts unnoticed |
| Backend | `apps/api`: Hono on Node, layered controller → service → repository, in-memory store for now | One language across front end, API and contracts; storage can change behind the repository |
| Target app | Built separately by the team. It must provide a start command, port, health check, reset/seed command and a manifest of planted bugs that agents never read | Ground truth for reliability (found / planted) and a repeatable demo |
| Out of scope | Authentication, billing, landing pages | Hackathon brief |

## Stages and owners

| Stage | Takes → gives | Owner |
|---|---|---|
| Find | `RunInput` → findings with evidence and a repro | Dev A |
| Fix | finding → patch and verdict | Dev B |
| Show | events → run lifecycle, storage, dashboard, metrics | Dev C |

Stages talk only through `packages/contracts`. A stage that needs a new field adds it there first.

## Layout

| Path | What |
|---|---|
| `apps/main-fe` | Dashboard. Mocks in `src/mocks`, design tokens in `src/styles/global.css` |
| `apps/api` | HTTP API. So far: `GET /health`, `POST /runs`, `GET /runs/:id` |
| `packages/contracts` | Zod schemas shared by every stage. So far: `RunInput`, `Run`, `StepMetrics` |
| `packages/*`, `apps/*` | npm workspaces. Add a package when a subsystem starts, not before |
| `ml/` | Research and benchmarks (Python). Not part of the product build |

## Open

- Model routing inside a `/sentra` session: which steps run on the session model, on cheaper subagents, or on the self-hosted model, and how cost per run is measured
- How `/sentra` is installed in the project under test (personal skill or plugin)
- How the optional dashboard reads a run: the run folder on disk, or through the API
- Contract shapes: finding, evidence, repro script, patch, verdict, run events, planted-bug manifest
- App map: how routes and functionality are discovered and stored
- Model routing: tiers, the escalation signal, which Claude model does which job
- Storage, event transport to the dashboard, and the API error shape as a contract
- Agent runtime (the browser worker): no package yet
- Front end: which screens come first, data-fetching library, how JSON mocks give way to real endpoints
- Compose layout and how app instances get ports
- Metric definitions: speed, reliability, infrastructure use, cost per run
