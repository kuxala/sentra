# Sentra demo (no Claude needed)

Requires Node >= 22 and git. Works natively on macOS, Linux and Windows (PowerShell or cmd, no WSL needed). WSL2 is the fallback if something Windows-specific breaks.

The commands are the same everywhere. Run them from the repo root.

## Steps

1. `npm install`
   Also downloads Chromium for Playwright (root `postinstall`). If that was skipped, run `npm run install:browsers -w @sentra/runner`.
2. `npm test`
   Starts everything it needs when nothing is running yet: copies the demo app (Lumen Supply, a styled multi-page home-office store with one planted SAVE10 coupon bug) into `.demo/app` (throwaway git repo, first run only) and starts the app, runner, API and dashboard in the background (log: `.demo/stack.log`). It opens the dashboard in your browser, runs the hand-written tests in `demo/tests/` while the dashboard shows them live, and ends with a report path: open it.
   - 14 hand-written tests compile to 25 executions across the desktop, mobile and slow-connection profiles; the totals line reads `25 planned, 25 run, 24 passed, 1 failed` (the coupon test).
   - Browser capacity is measured once and cached for 24 hours per machine (`.demo/app/.sentra/capacity-cache.json`); the output says `cached from <time>` or `measured now`. `npm test -- --recalibrate` forces a new measurement.
   - `npm test -- --headed` shows the browser windows while the tests run.
   - The stack keeps running after the tests; the command prints how to stop it (`kill -INT <pid>`, or `taskkill /PID <pid> /T /F` on Windows).
   - If Python 3 is missing, the tests and results table still run; only the HTML report is skipped (install Python 3 to get it).

`npm start` is still there to run the stack in the foreground (Ctrl-C stops everything); `npm test` then reuses it. URLs:
- dashboard http://localhost:5180
- API http://localhost:5181
- runner http://127.0.0.1:5182
- demo app http://127.0.0.1:5190

The coupon test fails on purpose: the fixture app has a planted bug (10% coupon takes 10 cents off instead of 10%). That FAIL is the expected result.

## Optional

`npm run demo:verify` shows a Verified result (good patch) next to an Unverified one (regression patch).

## Port overrides

`npm start` (and `npm test` when it starts the stack) exits with a message naming the service if a port is taken. It never kills anything. Override with env vars:

| Variable | Default | Service |
|---|---|---|
| `DEMO_APP_PORT` | 5190 | demo app |
| `SENTRA_RUNNER_PORT` | 5182 | runner daemon |
| `API_PORT` | 5181 | API |
| `FE_PORT` | 5180 | dashboard |

Use the same values for `npm start` and `npm test`.

bash / zsh / WSL2:

```bash
DEMO_APP_PORT=5290 FE_PORT=5280 npm test
```

PowerShell (the variables last for the session):

```powershell
$env:DEMO_APP_PORT=5290; $env:FE_PORT=5280; npm test
```

cmd: `set "DEMO_APP_PORT=5290" && set "FE_PORT=5280" && npm test`

To reset the demo app: stop the stack, delete `.demo/`.
