<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
    <img src="docs/assets/banner-light.svg" width="820" alt="Mission Control: Functional, Security, Mobile and Chaos agents running side by side.">
  </picture>
</p>

<h1 align="center">Sentra</h1>

<p align="center"><b>Find, reproduce, and verify bugs in a local web app.</b><br>
You point Claude Code or Codex at a running app. Sentra tests it, patches failures in a git worktree, and checks the patch.<br>
The runner does not call a model. Counts and the Verified or Unverified verdict come from files on disk.</p>

<p align="center">
  <a href="https://github.com/kuxala/sentra/actions/workflows/demo-windows.yml"><img src="https://img.shields.io/github/actions/workflow/status/kuxala/sentra/demo-windows.yml?branch=main" alt="Demo workflow status"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white" alt="Requires Node 22 or newer">
</p>

<p align="center"><b><a href="#quick-start">Quick start</a></b> · <a href="#usage">Usage</a> · <a href="#results">Results</a> · <a href="#learn-more">Learn more</a> · <a href="#license">License</a></p>

<p align="center">
  <img src="docs/assets/demo.gif" width="820" alt="Mission Control: a grid of agents testing a store, with BUG-12 open for a coupon applied twice.">
  <br>
  <sub>Recording of Mission Control. That screen is not in this repository. What runs here is the runner and the demo shop. <a href="docs/assets/demo.mp4">MP4</a>.</sub>
</p>

## How it works

<table>
  <tr>
    <td width="25%" valign="top"><b>Map</b><br><code>npm start</code> runs the demo app on port 5190 and the runner on port 5182. The runner maps routes with headless Chromium.</td>
    <td width="25%" valign="top"><b>Test</b><br><code>/sentra</code> runs Functional and Chaos agents. Visual checks are geometry, not a model.</td>
    <td width="25%" valign="top"><b>Fix</b><br>Each confirmed failure is reproduced, then patched in a git worktree beside the original app.</td>
    <td width="25%" valign="top"><b>Verify</b><br>The same profile runs on both sides. The HTML report is <code>.sentra/reports/&lt;run&gt;/</code>.</td>
  </tr>
</table>

## Quick start

Requires Node 22 or newer. Claude Code for `/sentra`, or Codex with the daemon started by you. Not published to npm.

```sh
npm install
npm start
npm run demo:verify
```

`npm install` also installs the pinned Chromium. `demo:verify` expects Verified for the good patch and Unverified for the regression patch.

In the repo under test, with its app already running:

```text
/sentra
```

Install that command once with `npm run install:skill`, then start a new session.

## Usage

```sh
npm run cli -w @sentra/runner -- --help
npm run cli -w @sentra/runner -- profiles
npm run cli -w @sentra/runner -- daemon start
npm run demo:verify -- --two-bugs
```

`profiles` prints the built-in browser profiles and does not need the daemon. `demo:verify --two-bugs` needs the demo app started with `--seed two-bugs`.

| Flag | What it does |
|---|---|
| `daemon start --port N` | Runner HTTP on 127.0.0.1. Default port 5182 (`SENTRA_RUNNER_PORT`, else `PORT`). |
| `session open --profile <id>` | Expands a frozen profile: `desktop-baseline`, `mobile-layout`, `slow-connection`, `service-failure`, `impatient-user`. |
| `run init --allowLocalWrites` | Lets the run write without a disposable fixture. Dev database only. |
| `test <files...> --app <url> --repo <path>` | Runs hand-written test files and prints the report path. |

Exit codes: 0 ok, 1 the command answered `ok: false`, 2 usage or transport error.

Codex cannot launch Chromium inside its sandbox. Start the daemon yourself with `npm start`, then follow [`.ai/skills/sentra/adapters/codex.md`](.ai/skills/sentra/adapters/codex.md).

## Results

Demo fixture on an Apple M3 with 16 GB, 2026-11-30, 4 browser slots. Before is the 1-slot baseline. Method and the other measurements: [docs/research/findings.md](docs/research/findings.md).

| Metric | Before | After |
|---|---|---|
| `npm run demo:verify` wall, median of 3 | 384 s | 247 s |
| Pipeline wall, median of 6 | 189 s | 120 s |
| `/sentra` subagent tokens | 513,909 | 363,666 |

No end-to-end run on a real target app is proven yet. The demo fixture is. Chromium only. `windows-chrome` and `android-chrome` are simulated conditions, not another OS or device. On a Mac, `windows-chrome` still misses native form-control geometry, `system-ui`, and emoji fonts.

## Compatibility

CI runs `npm test` and `npm run demo:verify` on `windows-latest` and `ubuntu-latest` with Node 24 ([`.github/workflows/demo-windows.yml`](.github/workflows/demo-windows.yml)). The table above was measured on macOS.

## Learn more

| Path | What |
|---|---|
| [`apps/runner`](apps/runner) | Daemon and `sentra-runner` CLI. Playwright 1.65.1. |
| [`packages/contracts`](packages/contracts) | Zod schemas shared by every stage. |
| [`packages/local-vision`](packages/local-vision) | Local UI-Venus click model bootstrap. |
| [`sentra-fidelity`](sentra-fidelity) | Browser fidelity probes and scorer. |
| [`docs/sentra-run`](docs/sentra-run/index.md) | Run design. |
| [`docs/research/findings.md`](docs/research/findings.md) | Earlier research notes. Section 5 is the demo-fixture timing above. |

## License

[MIT](LICENSE).
