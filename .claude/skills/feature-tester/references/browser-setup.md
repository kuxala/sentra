# Browser setup, parallel mode, and gotchas

Commands below use the Playwright MCP server and Claude Code as the example host. Other agents register MCP servers differently; the mechanics are the same.

## Sequential mode setup

If the browser tools are not available, register the server and restart the agent session — MCP tools load at session start:

```bash
claude mcp add -s user playwright -- npx @playwright/mcp@latest
```

The first run downloads a browser (`npx playwright install chromium`).

- **Headed is the default** so the user can watch the run.
- **Headless on request** ("run headless", "don't show it"): the flag is fixed at server launch and cannot toggle per run, so re-register and restart:

  ```bash
  claude mcp remove playwright -s user && claude mcp add -s user playwright -- npx @playwright/mcp@latest --headless
  ```

  Headless means no window and no focus theft; screenshots still work, but captcha-gated flows may fail. Revert by re-registering without `--headless`.

## Parallel mode

One MCP browser server is one browser with one active page, and the tools have no per-call tab target, so two agents on the same server stomp each other's navigation. Tab switching does not help — the active tab is global state.

The fix without N heavy browsers: run one browser and attach N lightweight MCP bridges to it over the Chrome DevTools Protocol. Each bridge tracks its own isolated context, with separate cookies and independent navigation.

### Setup (one-time; needs a session restart)

1. Launch one headless browser exposing a debugging port — the only heavy process:

   ```bash
   "<path-to-chrome>" --headless=new --remote-debugging-port=9223 --user-data-dir="<temp-dir>/qa-cdp" >"<temp-dir>/qa-cdp.log" 2>&1 &
   ```

2. Register one bridge per parallel agent, all pointed at that browser, each isolated:

   ```bash
   for i in 1 2 3; do
     claude mcp add -s user playwright-$i -- npx @playwright/mcp@latest --cdp-endpoint http://localhost:9223 --isolated
   done
   ```

3. Restart the session. Tools appear under one namespace per bridge. Memory cost is one browser plus a few small bridge processes, not N browsers.

### Dispatch rules

- Spawn one subagent per independent flow, all in one message.
- Each agent prompt must say which bridge namespace to use and to use only that one. Routing is by instruction; there is no hard per-agent allowlist.
- Give each agent a distinct account and a distinct screenshot prefix so concurrent sessions do not clobber each other's authentication or evidence.
- Each agent runs the same workflow — snapshot, act, screenshot — on its own namespace.
- Merge the per-agent step-to-result tables into one report.

### Fallback

If a bridge attaches to the default tab instead of isolating: register each bridge standalone (drop the endpoint flag, add `--headless`) so each spawns its own browser — heavier — or drive the browser from a script with one context and page per agent, which is fully isolated but loses snapshot-reference ergonomics.

### Teardown

Each agent closes its own session; then stop the shared browser (`pkill -f 'remote-debugging-port=9223'`) and optionally remove the bridges (`claude mcp remove playwright-1 -s user`, and so on).

## Gotchas

- **Radio or checkbox covered by its label:** clicking the input times out because another element intercepts pointer events. Click the row or label container that wraps the input.
- **Snapshot for actions, screenshot for evidence.** Screenshots cannot be acted on; the accessibility snapshot is the source of element references.
- **Stale references** produce "ref not found" — re-snapshot after any navigation or major DOM change.
- **Login:** fill both fields in one form-fill call, then click the submit button reference.
- **Scope big snapshots** to the region being acted on; it is faster and uses fewer tokens.
- **Captcha on registration** can block headless automation. Report it as an environment limitation.
