/**
 * Standalone replay slideshow: one HTML file with inline CSS and JS, frames referenced from the
 * `frames/` folder next to it. Captions come from runner step instructions (which can carry page
 * text), so every value interpolated into the page is HTML-escaped.
 */

export interface SlideshowFrame {
  /** File name inside the `frames/` folder next to the page, e.g. `0001.png`. */
  file: string;
  caption: string;
}

export interface RenderSlideshowPageParams {
  frames: SlideshowFrame[];
  title: string;
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml({ value }: { value: string }): string {
  return value.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);
}

/** Autoplay step, shared by the page script and written into the markup. */
const SLIDE_INTERVAL_MS = 800;

const PAGE_STYLE = `
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    background: #0b0d10;
    color: #e8eaed;
    font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 16px;
    padding: 16px 24px;
    border-bottom: 1px solid #22262c;
  }
  h1 { margin: 0; font-size: 15px; font-weight: 600; letter-spacing: 0.02em; overflow-wrap: anywhere; }
  #counter { margin: 0; color: #9aa4b2; font-variant-numeric: tabular-nums; }
  main {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    padding: 16px 24px 24px;
  }
  .slide { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 10px; max-width: 100%; }
  .slide[hidden] { display: none; }
  .slide img {
    max-width: 100%;
    max-height: 70vh;
    object-fit: contain;
    border: 1px solid #22262c;
    border-radius: 8px;
    background: #111418;
  }
  figcaption { max-width: 900px; color: #c7ccd4; text-align: center; overflow-wrap: anywhere; }
  .controls { display: flex; gap: 8px; }
  button {
    font: inherit;
    padding: 8px 14px;
    border: 1px solid #2c323b;
    border-radius: 8px;
    background: #161a20;
    color: #e8eaed;
    cursor: pointer;
  }
  button:hover { background: #1d232b; }
  .empty { margin: 0; color: #9aa4b2; }
`;

const PAGE_SCRIPT = `
  (function () {
    "use strict";
    var slides = Array.prototype.slice.call(document.querySelectorAll(".slide"));
    var counter = document.getElementById("counter");
    var playButton = document.getElementById("play");
    var intervalMs = ${SLIDE_INTERVAL_MS};
    var index = 0;
    var timer = null;

    function update() {
      slides.forEach(function (slide, position) {
        slide.hidden = position !== index;
      });
      counter.textContent = slides.length === 0 ? "0 / 0" : (index + 1) + " / " + slides.length;
      playButton.textContent = timer === null ? "Play" : "Pause";
    }

    function show(position) {
      if (slides.length === 0) {
        return;
      }
      index = ((position % slides.length) + slides.length) % slides.length;
      update();
    }

    function stop() {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
      update();
    }

    function start() {
      if (slides.length < 2 || timer !== null) {
        return;
      }
      timer = window.setInterval(function () { show(index + 1); }, intervalMs);
      update();
    }

    function toggle() {
      if (timer === null) {
        start();
      } else {
        stop();
      }
    }

    document.getElementById("prev").addEventListener("click", function () { stop(); show(index - 1); });
    document.getElementById("next").addEventListener("click", function () { stop(); show(index + 1); });
    playButton.addEventListener("click", toggle);
    document.addEventListener("keydown", function (event) {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        stop();
        show(index - 1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        stop();
        show(index + 1);
      } else if (event.key === " ") {
        event.preventDefault();
        toggle();
      }
    });

    show(0);
    start();
  })();
`;

/** One slide per frame, in order: image plus its caption. The first slide is visible before the script runs. */
function renderSlides({ frames }: { frames: SlideshowFrame[] }): string {
  return frames
    .map((frame, index) => {
      const caption = escapeHtml({ value: frame.caption });
      const hidden = index === 0 ? "" : " hidden";
      return `<figure class="slide"${hidden}>
        <img src="frames/${escapeHtml({ value: frame.file })}" alt="${caption}" loading="lazy">
        <figcaption>${caption}</figcaption>
      </figure>`;
    })
    .join("\n      ");
}

/** The replay as one self-contained page: inline CSS and JS, frames next to it, autoplay at 0.8 seconds. */
export function renderSlideshowPage({ frames, title }: RenderSlideshowPageParams): string {
  const safeTitle = escapeHtml({ value: title });
  const body =
    frames.length === 0
      ? '<p class="empty">No screenshots were captured for this run.</p>'
      : renderSlides({ frames });

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<header>
  <h1>${safeTitle}</h1>
  <p id="counter">${frames.length === 0 ? "0 / 0" : `1 / ${frames.length}`}</p>
</header>
<main>
      ${body}
  <div class="controls">
    <button type="button" id="prev">Previous</button>
    <button type="button" id="play">${frames.length < 2 ? "Play" : "Pause"}</button>
    <button type="button" id="next">Next</button>
  </div>
</main>
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
}
