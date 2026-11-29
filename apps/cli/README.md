# Sentra

Test a web app the way real customers use it. Run one command in the root of your repository:

```bash
npx sentra-qa
```

Sentra reads the app, starts it on a free port, picks a browser, runs the checks in `sentra-tests/` as each of the five customer types, and opens a live dashboard in your browser. When the run ends the terminal shows the totals, one line per problem, the report path and the dashboard address. The dashboard stays up until you press Ctrl-C, which stops the app and everything else Sentra started.

Local runs send nothing to Sentra Cloud and use no AI.

Requires Node.js 22 or newer and git. Works in macOS, Linux, PowerShell and cmd (no WSL needed).

## What Sentra detects

- The app folder (`appDir`) and its `package.json`.
- The start script: `dev` when it exists, otherwise `start`.
- The framework: Vite, Next.js, Create React App, Astro, Nuxt or Angular. The start command comes from the framework the script or the dependencies point at.
- The package manager from the lockfile: pnpm, yarn, bun, or npm when there is none.
- A free port, which Sentra passes to the app. It prints what it found, for example `Detected vite app, starting \`npm run dev -- --port 5291 --strictPort\` on port 5291`.
- The browser: an installed Google Chrome first, then a Chromium that Playwright downloaded earlier. Only when neither exists does Sentra download Chromium once and say so.

Sentra waits up to 2 minutes for the app to answer. If it does not, Sentra stops the app it started, shows the last 20 lines of the app's output and exits with code 2. If the repository has no `dev` or `start` script and no `startCommand`, Sentra says so and names the config setting to add.

## `sentra.config.json`

Optional, at the repository root. Every field has a default, so the file is only needed to override something:

```json
{
  "appDir": ".",
  "startCommand": "npm run dev -- --port {port}",
  "url": "http://localhost:3000",
  "readyPath": "/",
  "startupTimeoutMs": 120000,
  "profiles": ["desktop-baseline", "mobile-layout"],
  "testsDir": "sentra-tests",
  "ai": { "mode": "auto", "maxAuthoredTests": 8 },
  "failOnProblems": false,
  "cloudUrl": "https://your-sentra-cloud.example.com"
}
```

| Field | Default | Meaning |
|---|---|---|
| `appDir` | `"."` | App folder inside the repository. |
| `startCommand` | absent | Override for the start command. It must contain `{port}` and no shell metacharacters (`; & \| < > $ ( )`, backtick, newline). |
| `url` | absent | Use an app that is already running; Sentra starts nothing. |
| `readyPath` | `"/"` | Path that must answer before the app counts as started. |
| `startupTimeoutMs` | `120000` | How long to wait for the app. |
| `profiles` | all five | Customer types to test. |
| `testsDir` | `"sentra-tests"` | Folder with the committed test files. |
| `ai.mode` | `"auto"` | `"auto"` uses the free QA AI in CI; `"off"` turns it off. Local runs have no AI in this version. |
| `ai.maxAuthoredTests` | `8` | Upper bound on AI-authored checks per CI run. |
| `failOnProblems` | `false` | `true` makes a problem fail the run and the pull request check with exit code 1. |
| `cloudUrl` | absent | Sentra Cloud address for `ci` and comment commands. Falls back to `SENTRA_CLOUD_URL`. Required for `ci` and comment commands; there is no built-in default yet. |

`url` is for an app that is already running; otherwise Sentra detects and starts one app. One app per repository in this version.

## Writing tests in `sentra-tests/`

Each `*.json` file is one check in the `HandTestFile` format. It runs once per customer type listed in `profiles`.

```json
{
  "name": "FN-CART",
  "profiles": ["desktop-baseline", "mobile-layout"],
  "steps": [
    { "open": "/" },
    { "clickText": "Add to cart", "expect": "Added 1 to cart" },
    { "type": "coupon-input", "text": "SAVE10" },
    { "expect": "SAVE10 applied" }
  ]
}
```

- `name` is a scenario id such as `FN-CART` (`FN` functional, `CH` chaos).
- `profiles` lists the customer types this check runs as.
- `timeoutMs` (optional) is the per-step timeout.
- Steps, in order:
  - `{ "open": "/path" }` opens a path of the app. It must start with `/`.
  - `{ "click": "data-testid" }` clicks an element by `data-testid`.
  - `{ "clickText": "Visible text" }` clicks an element by its visible text.
  - `{ "type": "data-testid", "text": "..." }` types into an element by `data-testid`.
  - `{ "press": "Enter" }` presses a key.
  - `{ "expect": "Visible text" }` asserts that text is visible.
  - `click`, `clickText`, `type` and `press` also take an optional `expect`.

Without any test file Sentra runs one basic home-page check and prints how to add tests.

## Five customer types

| Label | `profiles` id |
|---|---|
| desktop shopper | `desktop-baseline` |
| phone user | `mobile-layout` |
| slow-connection user | `slow-connection` |
| user during an outage | `service-failure` |
| impatient user | `impatient-user` |

Results always say "simulated": no real device or operating system is used.

## GitHub: `init github` and `@sentra` commands

```bash
npx sentra-qa init github
```

This writes `.github/workflows/sentra.yml` and prints the next steps. If the file already exists it is left unchanged; pass `--force` to replace it. The workflow asks only for the permissions it needs: read the code, write pull request comments, and prove the repository's identity to Sentra Cloud. There is no account, API key or secret to create. Commit the file and push it, then every pull request gets one Sentra comment per push, updated in place. The workflow runs `ci` on `pull_request` and `gate` on `issue_comment`.

The same file handles comments on a pull request:

- `@sentra test` runs the full test.
- `@sentra test checkout on mobile` runs the named flow as the named customer type.
- `@sentra retest` runs the latest commit again.
- `@sentra explain <problem>` explains that problem and its steps to reproduce.
- `@sentra what did you test?` replies with the pages and flows that were tested and the ones that were not.

A comment Sentra cannot understand gets the list of commands and nothing runs.

Only the repository's owners, members and collaborators can start Sentra. A comment from anyone else gets a short note and nothing runs. Replies come from `github-actions[bot]`; GitHub does not suggest `@sentra` while typing in this version. Pull requests from forks are skipped.

## Use with Claude Code: `/sentra`

```bash
npx sentra-qa init claude
```

This writes the `/sentra` skill into `.claude/skills/sentra/` (`SKILL.md`, the agent prompts in `agents/`, and the repro and plan contracts the agents read). If the folder already exists it is left unchanged; pass `--force` to replace it. Then open Claude Code in this repository and type `/sentra`: it maps the running app, tests it with parallel agents, reproduces each failure, proposes a fix in a git worktree, verifies it and builds an HTML report. Fixes stay in worktrees; nothing is committed.

The skill drives the browser through the verification runner in this package, pinned to the version that wrote it:

```bash
npx sentra-qa@<version> runner daemon start
npx sentra-qa@<version> runner run init --name demo --appUrl http://127.0.0.1:5301/ --repoPath "$PWD" --startCommand 'npm run dev -- --port {port}' --scope all
npx sentra-qa@<version> runner --help    # every runner command
```

The daemon listens on `SENTRA_RUNNER_PORT`, else `PORT`, else 5182; stop it with `runner daemon stop`. The runner uses Playwright's Chromium; if a browser session fails to launch, run `npx playwright@1.65.1 install chromium` once. No Sentra checkout is needed.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success, including problems found unless `failOnProblems` is `true`, over quota, and a fork skip. |
| 1 | Problems found and `failOnProblems` is `true`. |
| 2 | Sentra itself failed: the app did not start, the config is invalid, or the upload failed. |

## Windows

Sentra works in PowerShell and cmd, and needs no WSL. The commands are the same as above. `npx` may ask once to install the package, and the browser download (when Chrome and Chromium are both missing) writes into your user profile. Paths in messages use the Windows separator; nothing else changes.

## Data

When the AI is on, text from the tested pages and the details of failed checks are sent to Sentra Cloud and to the AI provider (DeepSeek) to write checks and descriptions. Source code is not sent. Screenshots are uploaded to Sentra Cloud for the hosted dashboard and the replay, and they are deleted with the run.

## Retention and usage

Every tier keeps each hosted run for the same fixed time: 7 days by default, set by Sentra rather than by plan. After that the run's files are deleted and the link shows "This run has expired". Tiers (free, pro, team) differ only in usage: monthly runs, parallel browsers, AI budget and private repositories. Limits are subject to change; the current values and the upgrade page are at <https://sentra.dev/pricing>.

## Fixing

Sentra never changes code, never commits and never opens a fix pull request. It points you at the problem; you fix it with the tool you already use, for example `/sentra` in Claude Code, or by giving the problem text to Codex or Cursor.
