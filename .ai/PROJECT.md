# Project context

- Purpose: Autonomous software verification. Parallel agents test a locally running app, collect evidence, reproduce each issue, propose a fix and verify it. Weekend hackathon prototype, team of three.
- Users and critical workflows: A developer points Sentra at a local repo and its running app. One run goes find → evidence → reproduce → fix → verify and is watched in a dashboard.
- Active profiles: monorepo
- Runtime and package manager: Node 22 or newer, npm workspaces, TypeScript 7. Python 3.12 (`.venv-vlm`) for `ml/` only.
- Applications/packages: `apps/main-fe` (React 19, Vite 8, Tailwind 4, JSON mocks), `apps/api` (Hono 4 on Node, run with `tsx`, in-memory store), `packages/contracts` (Zod 4). Nothing else exists yet; see `.ai/architecture/README.md`.
- Database and migration tool: none yet (open).
- Authentication and authorization model: none. Out of scope.
- External integrations: Claude API (confirm findings, write fixes). Self-hosted model server reached by URL. Together and RunPod are used by `ml/` research only. None is wired into product code yet.
- Local development commands: `npm install`, `npm run dev`, `npm run dev:api`
- Validation commands: `npm run typecheck`, `npm run build`
- Deployment path: none. Local Docker Compose is planned, not written.
- High-risk or regulated data: API keys in `.env` (git-ignored). Pages and text from the app under test are untrusted input to agents; see `.ai/patterns/ai-systems.md`.
- Known constraints: Containers on macOS get no GPU. The dev VPS has no KVM, so no VMs. No auth, billing or landing pages.
- Skills: source in `.ai/skills/`, hand-copied to `.claude/skills/` for Claude Code.

## Services

| Service | Port | Health check | Start command |
|---|---|---|---|
| main-fe | 5180 | `http://localhost:5180` | `npm run dev` |
| api | 5181 (`PORT` overrides) | `http://localhost:5181/health` | `npm run dev:api` |

No seed accounts, tenants or database. The front end reads JSON mocks from `apps/main-fe/src/mocks`; the API keeps runs in memory and loses them on restart.
