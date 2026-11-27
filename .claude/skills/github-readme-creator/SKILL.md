---
name: github-readme-creator
description: Creates or upgrades GitHub READMEs that look striking and are actually useful - centered hero, honest badges, a real demo visual, how-it-works steps, a copy-paste quick start, light/dark-aware images - built only from facts verified in the repository. Use when the user asks to write, create, improve, redesign, modernise or "make cool" a README, wants a repo to look professional or launch-ready on GitHub, asks for badges, a banner, a header, a demo GIF or a terminal screenshot for a README, or points at a README they admire and wants theirs to look like it.
license: MIT
---

# GitHub README Creator

A README has about ten seconds to answer three questions: what is this, why would I care, how do I try it. Visual polish buys those ten seconds; accuracy keeps the reader afterwards. Everything on the page is either verified from the repository or left out - one fake badge or invented benchmark costs more trust than a plain page ever would.

## Pick the mode, and say which

| Mode | When | Result |
|---|---|---|
| **Quick** | Small tool, personal project, "nothing fancy", minutes available | About 60-100 lines: compact hero, one demo, install, usage, licence. At most one generated visual. |
| **Showcase** | Launch, open-sourcing, "like the ones on trending" | The full layout below, a banner if there is no logo, a real demo visual, how-it-works steps, depth moved to docs |
| **Refresh** | A README exists and is mostly right | Keep what is true and the anchors other pages link to; rebuild the first screen; fix lint errors; do not rewrite a voice that works |

## Workflow

1. **Collect facts.** `python3 scripts/repo_facts.py <repo>`, then read the existing README, the manifests and the tool's own `--help`. Find the GitHub `owner/repo` from the git remote or the user's message. If it is unknown, leave out every badge, link and clone URL that needs it (write "clone this repository, then:" in prose) and put it on the needs list - a `<owner>` placeholder renders as a broken image or a command that fails.
2. **Run what you will print.** Execute the install, quick-start and usage commands (in a temporary copy when they write files) and keep the real output: it is the best demo material you will get. A command you could not run is named in your final report.
3. **Write the message before the markup.** One line saying what it does and for whom, in about twelve words with no "blazing" or "powerful"; two or three sentences on how it works and what is different; the proof (a demo, an input and its output, or a number with its method); three or four how-it-works steps. If these are weak, no layout will save the page.
4. **Make the visuals** - see Visuals.
5. **Assemble** with the layout below; paste-ready blocks are in `references/section-recipes.md`.
6. **Lint until clean:** `python3 scripts/readme_lint.py README.md`. Zero errors before you finish. What GitHub does and does not render: `references/github-rendering.md`.
7. **Report:** mode; what you verified by running it; files created; **Needs from you** (logo, a recording, the repo slug, a licence, a social preview image) with exact instructions for each; and that the true preview is the file viewed on GitHub.

## Layout

Showcase uses all rows in this order. Quick uses 1, 3, 5, 6 and 10.

| # | Block | What makes it work |
|---|---|---|
| 1 | **Hero**, centered | Logo or banner, H1, bold one-liner plus two plain lines, up to five evidence-backed badges, one nav line of anchor links |
| 2 | Announcement | One line, only for real news: a release, a measured result |
| 3 | **Demo visual** | Shows the product doing its job; the caption says what is on screen and, for numbers, how they were measured |
| 4 | How it works | Three or four columns: a verb, one sentence, the command |
| 5 | **Quick start** | Three commands or fewer to a first success, the expected output, prerequisites in one line; for agent tools, a prompt to paste |
| 6 | **Usage** | Two to four real examples, most common first; an options table |
| 7 | Results and limits | Comparison or benchmark table only with measured numbers and a method link; a plain "what it does not do" - limits read as confidence |
| 8 | Compatibility | Platforms and versions actually tested |
| 9 | Learn more | Links into `docs/`; the README stays a landing page |
| 10 | Contributing, licence | One line each, linking files that exist |

First-screen rule: the name, the one-liner and either the visual or a runnable command are visible without scrolling. Keep the hero under about forty source lines; badges, sponsor rows and navigation that push the demo down are working against you.

## Visuals

- **Logo present:** use it at 120-160 px. **No logo:** `python3 scripts/svg_assets.py banner --title <name> --tagline <one-liner>`.
- **Demo, in order of preference:** an existing GIF or screenshot in the repo; for a CLI, `python3 scripts/svg_assets.py terminal --run '<real command>'`, which runs the command and draws its actual output as a sharp, tiny, theme-aware image (add `--command 'tool --help'` when the text to display differs from how you had to invoke it locally, such as `node bin/tool.js --help`); for a UI, a screenshot of the running app when a browser tool is available. If none is possible, do not fake one - put a recording brief on the needs list (what to show, under 20 seconds, at least 800 px wide, under 5 MB).
- **Light and dark:** generated images come as a pair wrapped in `<picture>`; use the printed block as is.
- **Diagram:** a `mermaid` block when three or more components interact. Not for decoration.
- **Emoji:** at most as markers in a feature list. None in headings, where they complicate anchors, and never carrying meaning alone.

## Honesty rules

- Badges come from the "backed by evidence" list that `repo_facts.py` prints. No stars, downloads or trending badges on a repo that has none. Never a hand-typed "build passing".
- A number appears only with a measurement you ran or a linked method. No measurement, no number.
- No testimonials, "used by" logos or awards unless the user supplies them.
- Platforms and versions are the ones tested; say "tested on" rather than "supports" when unsure.
- Features are what the code does today. Plans go under a heading that says so.
- State one real limitation when there is one. Readers find them anyway.

## Voice

Plain, specific, second person, present tense. Show an input and its output instead of describing it. Cut "simple", "easy", "just", "powerful", "seamless". Headings are the words people scan for: Install, Quick start, Usage, Configuration.

## Resources

Paths are relative to this skill's directory.

- `scripts/repo_facts.py` - fact sheet: identity, manifests, what exists, and which badges the repo can back up. Run first.
- `scripts/svg_assets.py` - `banner` and `terminal` subcommands; each writes a light and a dark SVG and prints the `<picture>` block.
- `scripts/readme_lint.py` - broken links and anchors, stripped HTML, placeholders, unbacked badges, missing alt text. Run last, until clean.
- `references/section-recipes.md` - read when assembling: copyable blocks for every layout row, plus the badge URL patterns.
- `references/github-rendering.md` - read when unsure whether GitHub renders something, or when the README is also shown on npm, PyPI or crates.io.
