---
name: dev-deck
description: Use when the user wants a talk, pitch, demo-day or conference presentation built as a live web app on localhost (not PowerPoint/Keynote) — "make a presentation/deck/slides/talk for <project>", "present my project", "5-minute talk", "slides like a real dev", animated web slides, or editing an existing dev-deck (slides.ts, themes, transitions).
---

# dev-deck — talks that run on localhost

The deck is a Vite + TypeScript app: you present it from Chrome at `localhost:5288`, so the address bar shows it's real software. Slides are typed data in `src/slides.ts`, rendered on a fixed 1600×900 stage that scales to any screen.

**What gives it the look:**
- A few faint wireframe **motifs chosen for the project**, kept in the side margins, (globes, coins, charts, chips, databases, currency or code glyphs) drift on a canvas behind everything and shift in parallax on each slide change. A `hero` backdrop shows one large shape.
- Every slide has a mono eyebrow header (`07 —— SECTION` on the left, `LABEL · 07/12` on the right).
- The footer has a slide counter, a segmented progress bar, and controls that appear only on mouse move.
- **Two-phase build:** a 0.4–0.6 s swap, then the content builds in a fixed order. Headline letters lift in tilted and muted, then the main visual, then body text fading from gray to ink, then chips, then secondary windows last.
- Numbers count up (on stepped stats, one card per press, each with its own count-up), tiles pop in, and app windows fly in stacked.
- Each slide picks its own transition. Basic: `fade`, `push`, `rise`, `zoom`, `shutter`, `carousel`. Card: `cube`, `flip`, `depth`, where the slide becomes a shadowed card over the still backdrop. Mask: `iris`, a portal suited to entering a themed era, and `blinds`. The footer label names the transition that brought you in.
- Stepped reveals: → reveals the next item before moving to the next slide.

**Templates and references:**
- Template: `template/` in this skill's directory.
- The copy and delivery rules below come from a slide-by-slide study of a strong conference deck that was delivered badly. The verdict: **copy good visuals, not rushed words or delivery.**
- Studying another talk: transcript (YouTube "Show transcript") + frames → study JSON (summaries in your own words, ≤8 short quotes in total, never the full transcript) → `python3 -I scripts/study_page.py <json> <frames> <video_url> <out.html> [title]` → headless Chrome → PDF.

## 1. Intake: ask before building (two rounds, both mandatory)

Never write slides, a script or a PDF before both rounds are answered. Code shows *what* was built. The talk is about *why*, and only the user knows that.

**Round A: story interview.** Ask in plain chat as a short numbered list; the answers are free text, so don't use AskUserQuestion. Ask all of these, even when the repo looks self-explanatory:
1. **Origin:** why did you build this? What happened that made you start (a moment, a frustration, a person)?
2. **Personal stake:** what's your background with this problem? Why are *you* the one to build it?
3. **Who it's for:** real users, or a specific person you picture? Any reaction or quote from a user?
4. **Turning point:** the moment it started working, or the moment you almost gave up.
5. **Surprise:** what did you learn that you didn't expect, technical or human?
6. **Honest status:** what's not done or not working yet, and what are you comfortable saying on stage?
7. **The ask:** what should the audience do afterwards (try it, give feedback, hire, invest, contribute)?

Use the answers as the backbone: the origin is the opener, the turning point becomes a `verdict` or `statement` beat, the surprise becomes a lesson, the ask goes on the closing slide. Quote the user's own phrasing in the script where it's good. If an answer is thin, ask one follow-up; don't invent the story.

**Round B: logistics.** Use one AskUserQuestion round (max 4 questions; fold the rest into "Other"). Skip any you can answer from the repo, and say what you inferred:

| # | Question | Why it matters | Default if skipped |
|---|---|---|---|
| 1 | **Audience and venue?** (meetup/conference, investors, hiring panel, team demo, class) | Sets the story arc and how technical the slides go | Technical meetup |
| 2 | **Length?** (3 / 5 / 10 / 20 min) | Slide count ≈ minutes × 2.4, about 25s per slide | 5 min → 12 slides |
| 3 | **The one thing they should remember?** | Becomes the closing line and the statement slide | Drawn from the story interview |
| 4 | **Look:** project brand, or a preset (`ember`, `terminal`, `blueprint`, `synth`, `riso`)? | Decides `brand.css` or `deck.theme` | Project brand in a **light** variant (it reads better in most rooms), plus `brand-dark` for `C` |
| 5 | **Name on the title slide?** Speaker name and handle/links for the closing slide | Personal data: never guess | Leave as "Your Name" placeholder |
| 6 | **Numbers you're allowed to show?** (users, revenue, stars), or "only what's in the repo" | Big-number slides are the strongest beats, and invented numbers are fatal | Repo-only |
| 7 | **Live demo?** If yes, which URL and at which point | Leave a `screen` slide or a hand-off slide | No demo |
| 8 | **Screenshots:** use existing ones, or capture fresh ones from the running app or prod? | Showcase slides need 1–4 images each | Existing; capture if fewer than 3 |
| 9 | **Delivery:** how comfortable are you presenting, and any lines or jokes you want in? | Sets how word-for-word the speaker script is | Full script, one line per → press |

**Picking a project** (when the user says "my most interesting project"): check authorship first with `git shortlog -sne`. Forks and clones of other people's work are out. Then rank by novelty × technical depth × demo visuals. Technical talks favour multi-runtime systems, native code, algorithms with real numbers, and hard bugs in `git log`.

Then gather material yourself (an Explore agent works well; tell it to return exact figures with file paths and to never invent numbers):
- From the repo: README, docs/, landing copy, package.json (stack), src/data (real numbers), git history (`git rev-list --count HEAD`, first and last commit dates).
- Images in screenshots/, public/og/ and captures/.
- Brand tokens from the design-system doc, tailwind config or CSS variables.

## 2. Story arc (5 min, 12 slides; scale proportionally)

| Beat | Kind | Purpose |
|---|---|---|
| 1 | `title` (backdrop `hero`) | Promise of the talk; accent = the key word |
| 2 | `stats` or `bignumber` | Stakes: the real-world number |
| 3 | `statement` | The problem in one sentence |
| 4 | `list` (stepped) | Why it's hard: 3 items |
| 5 | `statement` + wordmark (backdrop `hero`) | What the product is |
| 6–7 | `showcase` ×2 (alternate `tint`) | Features, with real screenshots |
| 8 | `stats` | Coverage or traction, using real counts only |
| 9 | `flow` (stepped) | How it works: a 4–5 node pipeline |
| 10 | `list` (stepped) | Principles, or what's different |
| 11 | `bignumber` | Build effort or momentum |
| 12 | `closing` | Echo the title's promise, then links + logo cloud |

**10 min (≈24 slides), technical audience:** intro (2), problem with a `verdict` beat (3), product tour of `showcase` slides (4), architecture with `layers` (1), then 3–4 deep dives each built as `flow` or `code` + `verdict`/`statement`, then hard problems as a `list` (2), numbers as `stats`/`bignumber` (2), lessons (2), closing (1).

**Other layouts:**
- `scene`: a full-bleed themed world (CSS art) with up to 5 floating glossy cards (image, video or text) that pop in and bob. `stepped` pins one card per press.
- `verdict`: a question, then → shows a huge answer ("No.") while the question dims. The `stamp` style slams the answer in like a rubber stamp.
- `code`: an editor window with highlighting; each → moves the highlight to the next group of lines. Use ≤14 lines and quote the code verbatim from the repo, never paraphrased.
- `layers`: architecture as stacked bands, one per press.
- `source`: on any slide, adds a mono source line at the bottom. Use it on every data slide.
- `video`: on an app window, plays a looping demo clip.

**Variety and colour (single-accent, same-component decks read as flat):**
- **Scenes:** use 1 `scene` slide per ~5 minutes at story beats: the origin, a "before" era, a mood shift, war stories. Presets: `sky` (bright early web), `night` (city after dark), `desk` (late night, monitor glow), `paper` (cork board of pinned notes), `blueprint`, `crt`. Fill them with real screenshots or video when you have them, otherwise text cards. Enter scenes with `iris` or `depth`.
- **Colour per section:** accents rotate automatically per section (accent → accent-2 → accent-3) across headlines, numbers, tags and answers. Give `brand.css` three distinct, vivid brand colours; `slide.tint` overrides one slide.
- **No layout more than twice in a row,** and no layout above ~30% of the deck. Mix stats, flow, code, verdict, scene, showcase, layers and list.

## 3. Build

```bash
cp -R <this-skill-dir>/template <parent-of-project>/<project>-deck   # sibling dir; keeps the product repo clean
cd <parent-of-project>/<project>-deck && npm install
mkdir -p public/shots && cp <project>/screenshots/*.png public/shots/   # reference as '/shots/x.png'
# brand font, if any: npm i @fontsource-variable/<font>, then @import it in src/brand.css
```

**Files to edit:**
- `src/slides.ts`: set `deck` (`title` in the tab bar, `theme`, `backdrop`, `speaker`, `guide`) and the `slides[]` array, each slide with `notes`. Types live in `src/types.ts`; the discriminated union on `kind` checks every field.
- `src/brand.css`: the project's palette, as **two blocks**: `brand` (light, the default) and `brand-dark`. Presenters press `C` to flip between them to suit the room (light for bright rooms, dark for dark rooms and big stages); the choice survives reloads for that browser session. Fill the same token contract as the presets in `styles.css`: `--paper --card --ink --ink-2 --muted --line --accent --accent-2 --accent-3 --tile --tile-1..5 --shadow --wire --wire-accent --page-bg`, plus optional `--display --display-weight --display-tracking`. `--shadow`, `--wire` and `--wire-accent` are `r, g, b` triplets.
- New layout: add an interface to the union in `types.ts`, a renderer and a `case` in `render.ts`, and CSS in `styles.css`. The `never` check flags any missing case.

**Backdrop motifs (`deck.backdrop`):** always replace the template's generic polyhedra with shapes from the project's domain. Use `hero` for the big shape on `backdrop: 'hero'` slides, and `field` for the drifting set (round-robin).

| Domain | hero | field |
|---|---|---|
| Money, economics, fintech | `globe` | `coin`, `bars`, glyphs `$ € ¥ £` |
| Data, backend, infrastructure | `cylinder` | `cylinder`, `cube`, `chip`, glyphs `{ }` `</>` |
| AI / ML | `icosa` | `chip`, `dodeca`, glyphs `AI` `∑` |
| Maps, travel, logistics | `globe` | `globe`, `pyramid`, `ring` |
| Creative or design tools | `dodeca` | `cube`, `ring`, glyphs `✦` `#` |
| Productivity, time, attention | `stack` or `clock` | `clock`, `eye`, `chip`, glyphs `⌘` `5s` |
| Platform or product with a layered logo | `stack` | the domain set above |

**Keep it quiet:** the default is 8 motifs, kept in the side margins, faint, and springing back after each slide change. Twenty drifting icons distract from the content, so don't raise `count` above about 10. The hero shape is the only one allowed near content.

Solids: `tetra cube octa icosa dodeca cubocta globe coin cylinder bars chip pyramid ring stack clock eye`. A glyph is any short string `{ kind: 'glyph', text }` drawn as outlined text spinning on its vertical axis. If a domain needs a new solid, add a builder in `backdrop.ts` using `ShapeBuilder` (`point`, `line`, `loop`, `box`) and add it to `SolidName`.

**Speaker notes and the guide (always write them).** These rules fix what went wrong in the studied talk: a great deck, rushed and hedged in delivery.

*Copy rules (slides and script):*
- Open with the strongest fact or the mission line in the first 10 seconds. Never apologise or mention prep time or how busy you are.
- Make one point per slide. If a slide holds two good stories, split it.
- Lead each chapter with its strongest example, not the general history.
- Ear and eye agree: the spoken line names what's on screen, and numbers are said exactly as shown. Rehearse the numbers.
- Use concrete outcomes ("one row instead of hundreds"), never abstract benefits ("keeps engineers on task").
- The payoff or news gets real time plus one "why this matters" line. Setup is ≤25% of the talk.
- Give dividers and section breaks a deliberate pause; they're breathing room, not a 2-second flash.
- Close on a callback to the title line, then one concrete ask (try it, the URL, hiring).
- Keep the answer slide and the spoken answer equally confident. No hedging under an emphatic "No."

*Delivery rules (written into `guide.tips` for every talk):*
- Script at 150 wpm. The guide flags any slide over its time by more than 15%, and any slide over 40 s per beat (split it).
- Replace "um" with a silent pause. Stop for a full beat after every big number and every punchline.
- Pre-mark the slides to cut if behind (`notes.cutIfBehind`; the guide shows ✂). Skip them silently and never say "I'm over time".
- Something changes on screen every 15–30 s: stepped reveals, not 100-second monologues.
- Say the bridge line while pressing →.

Format:
- Each slide has `notes: { seconds, goal, say[], cues?, bridge? }`.
- `say` is word-for-word, conversational, with one line per → press on stepped slides.
- `bridge` is the sentence spoken *while* pressing → to the next slide.
- The `seconds` values must sum to the talk length.
- `deck.guide` holds `{ thesis, audience, tips[], qa[] }`. Write 5–8 likely questions, with answers grounded in the repo.
- `localhost:5288/guide` renders the guide: cover with run of show, one block per slide with a live thumbnail, then delivery tips, Q&A and keys. Export it to PDF:
  ```bash
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --no-pdf-header-footer \
    --virtual-time-budget=8000 --print-to-pdf="$PWD/speaker-guide.pdf" "http://localhost:5288/guide"
  ```
- Tips should be specific to this talk: which slide to cut when running long, which slide needs a serious tone, and where to pause for count-ups.

**Animation hooks you can use in `custom` HTML:**
- `class="r" style="--r:N"`: staggered entrance.
- `data-step="N"`: shows from step N onward.
- `data-step-only="N"`: shows only at step N.
- `data-step-tab="N"`: gets `.current` at step N.
- `data-count="296"`: counts up from 0.

**Content rules:**
- Titles are plain text, because they split on spaces into animated words. Other strings are HTML.
- Uncommitted code, or docs that contradict the code: present what the code does, and flag the gap in `guide.tips` ("BEFORE PRESENTING: …").
- Security or privacy gaps found during research go in the guide and Q&A, never on public slides.
- Every number must trace to a file, a source, or the user. Put the source in `label` (e.g. `SIPRI 2025 actuals`). If you can't source it, cut it or ask.
- Keep the accent colour on the one phrase that matters per slide.
- Write 3 items per list, ≤ 8 words per item title, and ≤ 12 words per statement.
- Give transitions meaning:
  - `cube` for rotating through sibling features;
  - `iris` to enter a themed or era section;
  - `zoom` for single big statements;
  - `depth`/`rise` for section changes;
  - `push` for continuing an argument.
  - Use 5–7 types per talk, not all 11.
- Mono labels are ≥14px on the stage. Anything smaller is unreadable on a stream or projector.

## 4. Verify, then hand over

1. `npx tsc --noEmit` (no unit tests).
2. Run `npx vite --port 5288 --strictPort` in the background, open `localhost:5288` in Chrome, and screenshot every slide. Drive the deck with JS (`dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}))`) or by setting `location.hash = '#N'`. Real clicks from the browser tool can land on footer buttons.
3. Check for: text overflowing cards, windows covering copy, logos colliding with the header, units wrapping, and an unreadable accent on the theme.
4. Generate `speaker-guide.pdf` (command above), check it (`pdftoppm -r 45 -png`, then read the pages), and confirm the seconds add up.
5. Tell the user: the path, `npm run dev`, the keys, `speaker-guide.pdf`, and the `/print` → ⌘P route for a slides PDF backup.

## Keys

→/Space next · ← previous · Home/End · **G** grid overview · **T** cycle transitions · **C** theme: brand light ↔ dark first, then presets (kept for the browser session; `deck.theme` is the default) · **B** toggle backdrop · **F** fullscreen · **?** help · URL `#N` deep-links.

## Common mistakes

| Mistake | Fix |
|---|---|
| Copying a reference talk's exact look | Use the project brand or a preset, and add one signature flourish per theme |
| Invented stats ("10k users") | Repo, sources, or ask; no exceptions |
| Placeholder windows left in a final deck | Capture real screenshots (Chrome window capture or Playwright `page.screenshot`) |
| HTML or emphasis inside `title` strings | Use the separate `accent` field |
| Running inside the product repo | Use a sibling `<project>-deck/`, so the product's build, lint and Tailwind globs never see it |
| Generic polyhedra on a domain-specific talk | Pick `deck.backdrop` motifs that mean something for the project |
| Script lines that just repeat the slide | `say` adds context the slide doesn't show; the slide is the headline |
| Presenting with the controls visible | They auto-hide; don't move the mouse, and use the clicker or arrow keys |
