# Section recipes

Copy, then replace every capitalised placeholder with a verified value. Blocks follow the layout rows in SKILL.md. Leave a blank line between an HTML block and Markdown, or the Markdown will not render.

## Contents
1. Hero
2. Badges
3. Announcement line
4. Demo visual
5. How it works
6. Quick start
7. Usage and options
8. Results, comparison, limits
9. Compatibility
10. Learn more, contributing, licence
11. Collapsible detail and callouts

## 1. Hero

```html
<p align="center">
  <img src="docs/assets/logo.png" width="140" height="140" alt="PROJECT logo">
</p>

<h1 align="center">PROJECT</h1>

<p align="center"><b>ONE LINE: WHAT IT DOES AND FOR WHOM.</b><br>
Second line: how it works, in plain words.<br>
Third line: what makes it different, or what it deliberately does not do.</p>

<p align="center">
  BADGES
</p>

<p align="center"><b><a href="#quick-start">Quick start</a></b> · <a href="#usage">Usage</a> · <a href="docs/">Docs</a> · <a href="#contributing">Contributing</a></p>
```

With a generated banner instead of a logo, paste the `<picture>` block from `svg_assets.py banner` above the H1 (keep the H1; the lint warns without one).

Quick mode hero, no HTML needed:

```markdown
# PROJECT

**ONE LINE: WHAT IT DOES AND FOR WHOM.** One more sentence on how.

BADGES
```

## 2. Badges

Up to five, in this order: build, version, licence, runtime, one project-specific fact. Each has alt text and, where it helps, links to the thing it reports.

| Badge | URL pattern | Only if |
|---|---|---|
| CI | `https://img.shields.io/github/actions/workflow/status/OWNER/REPO/WORKFLOW.yml?branch=main` | the workflow file exists |
| Licence | `https://img.shields.io/github/license/OWNER/REPO` | a LICENSE file exists |
| Release | `https://img.shields.io/github/v/release/OWNER/REPO` | a release is published |
| npm | `https://img.shields.io/npm/v/PACKAGE` | published (`npm view PACKAGE version`) |
| PyPI | `https://img.shields.io/pypi/v/PACKAGE` | published |
| crates.io | `https://img.shields.io/crates/v/CRATE` | published |
| Top language | `https://img.shields.io/github/languages/top/OWNER/REPO` | public repo |
| Static fact | `https://img.shields.io/badge/LABEL-MESSAGE-COLOR` | you verified the fact |

Static badge text: spaces as `%20` or `_`, a literal dash as `--`, colours as names or hex without `#`. Add `?logo=NAME&logoColor=white` for a brand icon, `?style=for-the-badge` for a large call-to-action button (community links, sponsor) - one or two of those at most.

```html
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-555" alt="MIT licence"></a>
<img src="https://img.shields.io/badge/node-%E2%89%A520-339933?logo=node.js&logoColor=white" alt="Requires Node 20 or newer">
```

A static licence or runtime badge needs no repo slug, which makes it the safe choice before the repository is public.

## 3. Announcement line

```html
<p align="center">New in VERSION: <a href="CHANGELOG.md">WHAT CHANGED</a>. MEASURED RESULT, IF ANY.</p>
```

## 4. Demo visual

```html
<p align="center">
  <img src="docs/assets/demo.gif" width="820" alt="WHAT HAPPENS ON SCREEN, IN ONE SENTENCE, INCLUDING ANY NUMBERS SHOWN">
  <br>
  <sub>WHAT THIS SHOWS AND ON WHAT HARDWARE OR DATA. <a href="docs/benchmarks.md">How it was measured</a>.</sub>
</p>
```

Alt text describes the content for someone who cannot see it; the caption tells everyone what they are looking at. For a CLI, the `<picture>` block from `svg_assets.py terminal --run '...'` replaces the `<img>`.

Simple input-and-output proof, no image needed:

````markdown
```console
$ COMMAND "REAL INPUT"
REAL OUTPUT
```
````

## 5. How it works

```html
<table>
  <tr>
    <td width="33%" valign="top"><b>VERB ONE</b><br><code>COMMAND</code> does the first thing, in one sentence.</td>
    <td width="33%" valign="top"><b>VERB TWO</b><br><code>COMMAND</code> does the second thing.</td>
    <td width="33%" valign="top"><b>VERB THREE</b><br>What the user ends up with.</td>
  </tr>
</table>
```

Three or four cells. Each starts with a verb and names the real command or file. More than four steps means the explanation belongs in docs with a diagram.

## 6. Quick start

````markdown
## Quick start

Requires RUNTIME VERSION.

```sh
INSTALL COMMAND
FIRST COMMAND THAT DOES SOMETHING VISIBLE
```

You should see:

```text
REAL OUTPUT
```
````

For tools driven by a coding agent, lead with a prompt to paste, then the manual route:

````markdown
Paste this into your coding agent:

```text
Install PROJECT: run `INSTALL COMMAND`, then `SETUP COMMAND`. Tell me when it is done.
```

Or yourself:

```sh
INSTALL COMMAND
```
````

Not published to a registry yet: say so in one line and give the clone-and-run route. Do not print an install command that would fail.

## 7. Usage and options

````markdown
## Usage

```sh
COMMAND COMMON CASE          # what it gives you
COMMAND SECOND CASE --flag   # when you would use it
```

| Option | Default | What it does |
|---|---|---|
| `--flag <value>` | `default` | One line. |
````

Take options from the tool's `--help` output or its argument parser, never from memory.

## 8. Results, comparison, limits

```markdown
| REAL WORKLOAD, SAME OUTPUT | Before | With PROJECT |
| --- | ---: | ---: |
| WHAT WAS RUN, ON WHAT | 12.4 s | **1.1 s** |

Measured on HARDWARE, N runs each ([method](docs/benchmarks.md)).

**What it does not do:** ONE OR TWO REAL LIMITS, plainly.
```

Right-align numeric columns with `---:`. No table without numbers you measured or can link.

## 9. Compatibility

```markdown
| Platform | Status |
|---|---|
| macOS (arm64) | Tested |
| Linux (x64) | Tested in CI |
| Windows | Not tested |
```

## 10. Learn more, contributing, licence

```markdown
## Learn more

- [How it works](docs/how-it-works.md)
- [Configuration](docs/configuration.md)
- [FAQ](docs/faq.md)

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)
```

Link only files that exist. No CONTRIBUTING file: write two sentences on how to run the tests instead.

## 11. Collapsible detail and callouts

```html
<details>
<summary><b>Full option reference</b></summary>

Markdown here, after a blank line.

</details>
```

```markdown
> [!WARNING]
> What can go wrong and how to stay safe, in two sentences.
```

Use a callout for something that can lose data, cost money or surprise the reader - one or two per README, or they stop being read.
