# What GitHub renders in a README

## HTML that survives
`<p align>`, `<div align>`, `<h1 align>`…`<h6>`, `<img src width height alt align>`, `<picture>` with `<source media srcset>`, `<a href>`, `<br>`, `<b>`, `<i>`, `<sub>`, `<sup>`, `<kbd>`, `<code>`, `<pre>`, `<details>` with `<summary>`, `<table>`, `<tr>`, `<td width valign align>`, `<th>`.

## HTML that is stripped
`<style>`, `<script>`, `<iframe>`, `<form>`, `<link>`, `style="..."`, event handlers, most `class` attributes. Layout therefore comes from `align`, `width`, tables and images - not CSS. Inline `<svg>` is removed; reference an `.svg` file with `<img>` instead (scripts and external fonts inside it will not run or load, so use system font stacks).

## Markdown extras
- **Alerts:** `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]` on the first line of a blockquote.
- **Diagrams:** fenced `mermaid` blocks render as diagrams.
- **Task lists, footnotes (`[^1]`), tables with alignment (`:---`, `:---:`, `---:`), emoji shortcodes, `$math$`.**
- **Code fences:** give a language (`sh`, `console`, `text`, `js`, `json`, `diff`). Use `console` when showing a prompt and output together, `sh` for commands to copy - a copied `$` breaks the paste.
- A blank line is required between an HTML block and the Markdown that follows it; Markdown inside a block-level HTML tag is not parsed without one.

## Links, anchors, images
- **Relative links and image paths** (`docs/guide.md`, `docs/assets/demo.gif`) resolve on every branch and fork. Use them for everything inside the repo.
- **Heading anchors:** lowercase, punctuation removed, spaces to hyphens: `## Quick start` is `#quick-start`. A repeated heading gets `-1`, `-2`. Emoji and symbols are dropped, which is why headings should be plain words.
- GitHub shows an outline button for long READMEs, so a hand-written table of contents is rarely needed; one nav line in the hero is enough.
- **Theme-aware images:** `<picture>` with `<source media="(prefers-color-scheme: dark)" srcset="...-dark.svg">` and a light `<img>` fallback follows the viewer's GitHub theme.
- **Sizing:** set `width` on images so the layout does not jump; 820-860 px suits a full-width demo, 120-160 px a logo. Keep any single image under about 5 MB; prefer SVG for banners and terminal shots, GIF or a linked video for motion.
- **Video:** a video file committed to the repo does not play inline. Use a GIF, or link the video.
- The README is truncated beyond roughly 500 KiB.

## Where the README is found
GitHub shows the first of `.github/README.md`, `README.md` in the root, `docs/README.md`. Translations conventionally live in `docs/README_xx.md`, linked from a small language line under the title.

## The same README on package registries
npm, PyPI and crates.io render the README too, but they do not resolve relative image paths and they ignore GitHub alerts and `<picture>` theming. For a published package either use absolute `https://raw.githubusercontent.com/OWNER/REPO/BRANCH/path` URLs for images, or accept that images show only on GitHub. Check which matters to the project before choosing.

## Things outside the file
- The **About** description, topics and website link sit beside the README and are set in the repository settings, not in the file. Suggest values for them.
- The **social preview** (the image shown when the repo link is shared) is uploaded in repository settings; 1280x640 is the recommended size. The generated banner can serve after conversion to PNG.

## Previewing
The only exact preview is GitHub itself: push to a branch and open the file there. A local Markdown preview is close for structure but not for alerts, theming or sanitisation. To check structure without pushing, `gh api markdown -f mode=gfm -f text="$(cat README.md)"` returns the rendered HTML (this sends the README text to GitHub's API; relative images will not load in the result).
