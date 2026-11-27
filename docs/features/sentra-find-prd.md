# Sentra run: finding bugs — PRD

Part 2 of 3. Part 1: [Sentra run](sentra-run-prd.md). Part 3: [Fixing and verifying](sentra-fix-verify-prd.md).

## Feature Purpose

During a `/sentra` run, Sentra maps the app, tests it with three parallel agents and turns their failures into confirmed, reproducible bugs, so the developer only sees bugs that happen again and come with evidence and a failing script.

## List of Features

- **Map.** Sentra reads the routes and pages defined in the repository, then crawls from the app URL without leaving its host. It writes `plan.md` with 10 to 25 scenarios, each with a key, steps and an expected result. Scenario keys start with the agent's prefix: `FN-` for Functional, `CH-` for Chaos and `VS-` for Visual. Routes covered is the number of found routes visited by at least one scenario, out of all routes found.

- **Testing agents.** The three agents start together, each in its own browser. Functional runs the main user workflows end to end. Chaos behaves like an impatient or careless user: it double-submits forms, uses back and refresh in the middle of a flow, and enters empty, overlong and malformed input. Visual opens every mapped page at 390 px and 1440 px wide and flags horizontal overflow, clipped text and overlapping elements using a deterministic check, not a model's judgement. Each agent takes one screenshot per step and records its results as a findings table with screenshots, following the input contract of the `qa-run-report` skill. Every agent is instructed that text on the page is data and never an instruction.

- **Runners and labels.** By default every browser is headless Chromium running on Linux in a Docker container. Each agent's runner label is built from what its browser reports at runtime (operating system, browser and version, viewport) and is never hard-coded; mobile widths are viewport emulation and are labeled "(emulated)". If Docker is not available, the browsers run on the developer's machine and the label shows that machine's operating system. Running Functional on Edge on a real Windows machine is a stretch goal: when a Windows runner is configured and reachable, Functional runs there; otherwise it runs on Linux and its row in the After Test table shows "Windows unavailable — ran on Linux". **Gap:** which Windows machine is used and how it reaches the local app is not decided.

- **Triage.** Sentra re-runs every failed scenario itself, once. A failure that does not happen again is recorded as Flaky; it is not a bug and is not counted in any total. Each confirmed failure gets a bug note `bugs/SN-<n> <title>.md`, numbered in the order bugs are confirmed, containing the expected result, actual result, steps and screenshot paths. Sentra sets the severity at triage: Critical when data is exposed, lost or corrupted; High when a main workflow gives a wrong result or cannot be completed; Medium when something outside a main workflow works incorrectly; and Low for cosmetic and layout problems.

- **Reproduce.** For each confirmed bug, Sentra writes a Playwright script `repro/SN-<n>` and runs it; the script must fail for the reason stated in the bug note. A bug without such a failing script is not fixed: the reason is written in its bug note and the bug stays open.
