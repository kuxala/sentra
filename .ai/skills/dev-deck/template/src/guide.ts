import { renderSlide, sectionIndexes } from './render';
import type { DeckConfig, Slide, SpeakerGuide } from './types';

/**
 * Speaker guide at `?guide`: cover + run-of-show, one block per slide (thumbnail, goal, lines, cues,
 * bridge), then delivery tips, Q&A prep and keys. Print with ⌘P or headless Chrome → PDF.
 */

const pad = (value: number): string => String(value).padStart(2, '0');

/** Comfortable talk pace. Most speakers rush past 170 wpm under adrenaline; script for 150. */
const WORDS_PER_MINUTE = 150;

function wordsIn(slide: Slide): number {
  return (slide.notes?.say ?? []).join(' ').split(/\s+/).filter(Boolean).length;
}

const spokenSeconds = (words: number): number => Math.round((words / WORDS_PER_MINUTE) * 60);

function clock(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${pad(Math.round(totalSeconds % 60))}`;
}

function cover(deck: DeckConfig, slides: Slide[], totalSeconds: number): string {
  let elapsed = 0;
  const rows = slides
    .map((slide, index) => {
      const seconds = slide.notes?.seconds ?? 0;
      const start = elapsed;
      elapsed += seconds;
      const cut = slide.notes?.cutIfBehind ? ' <span class="g-cut">✂ cut if behind</span>' : '';
      return `<tr><td>${pad(index + 1)}</td><td>${slide.section}</td><td>${slide.notes?.goal ?? '—'}${cut}</td><td>${clock(start)}</td><td>${seconds}s</td></tr>`;
    })
    .join('');
  const guide = deck.guide;
  return `<section class="g-cover">
    <p class="g-eyebrow">Speaker guide</p>
    <h1>${deck.title}</h1>
    ${deck.speaker ? `<p class="g-speaker">${deck.speaker}</p>` : ''}
    <div class="g-facts">
      <div><b>${clock(totalSeconds)}</b><span>total</span></div>
      <div><b>${slides.length}</b><span>slides</span></div>
      <div><b>${Math.round(totalSeconds / slides.length)}s</b><span>avg / slide</span></div>
      <div><b>${clock(spokenSeconds(slides.reduce((sum, slide) => sum + wordsIn(slide), 0)))}</b><span>script at ${WORDS_PER_MINUTE} wpm</span></div>
    </div>
    ${guide ? `<div class="g-thesis"><span>If they remember one thing</span><p>${guide.thesis}</p></div><p class="g-audience"><b>Audience:</b> ${guide.audience}</p>` : ''}
    <h2>Run of show</h2>
    <table class="g-table"><thead><tr><th>#</th><th>Section</th><th>Goal</th><th>Starts</th><th>Time</th></tr></thead><tbody>${rows}</tbody></table>
  </section>`;
}

function slideBlock(slide: Slide, index: number, total: number, start: number, sectionIndex: number): string {
  const notes = slide.notes;
  const lines = notes?.say.map((line) => `<blockquote>“${line}”</blockquote>`).join('') ?? '<p class="g-empty">No notes yet.</p>';
  // Something should change on screen every 15–30 s; a long slide with no steps is a monologue.
  const beats = Math.max(1, notes?.cues?.filter((cue) => cue.includes('→')).length ?? 0);
  const monologue = (notes?.seconds ?? 0) / beats > 40
    ? '<p class="g-warn">Over 40 s per beat — split into steps or two slides.</p>'
    : '';
  const cues = notes?.cues?.length ? `<ul class="g-cues">${notes.cues.map((cue) => `<li>${cue}</li>`).join('')}</ul>` : '';
  return `<article class="g-slide">
    <header>
      <span class="g-num">${pad(index + 1)}</span>
      <span class="g-section">${slide.section}</span>
      <span class="g-pace ${spokenSeconds(wordsIn(slide)) > (notes?.seconds ?? 0) * 1.15 ? 'over' : ''}">${wordsIn(slide)} words ≈ ${spokenSeconds(wordsIn(slide))}s</span>
      <span class="g-time">${clock(start)} · ${notes?.seconds ?? 0}s</span>
    </header>
    <div class="g-body">
      <div class="g-left">
        <div class="thumb g-thumb"><div class="g-thumb-stage">${renderSlide(slide, { index, total, sectionIndex })}</div></div>
        ${cues}${monologue}${notes?.cutIfBehind ? '<p class="g-cut">✂ Cut silently if behind</p>' : ''}
      </div>
      <div class="g-right">
        ${notes ? `<p class="g-goal"><b>Goal</b>${notes.goal}</p>` : ''}
        <div class="g-say"><b>Say</b>${lines}</div>
        ${notes?.bridge ? `<p class="g-bridge"><b>Bridge →</b>“${notes.bridge}”</p>` : ''}
      </div>
    </div>
  </article>`;
}

function appendix(guide: SpeakerGuide | undefined): string {
  const tips = guide?.tips.length ? `<h2>Delivery</h2><ul class="g-tips">${guide.tips.map((tip) => `<li>${tip}</li>`).join('')}</ul>` : '';
  const qa = guide?.qa.length
    ? `<h2>Q&amp;A prep</h2>${guide.qa.map((item) => `<div class="g-qa"><p class="g-q">${item.question}</p><p>${item.answer}</p></div>`).join('')}`
    : '';
  const keys: Array<[string, string]> = [
    ['→ / Space', 'next step or slide'], ['←', 'back'], ['G', 'grid of all slides — jump anywhere'],
    ['F', 'fullscreen'], ['B', 'backdrop on/off'], ['Mouse move', 'shows the footer controls (keep still while talking)'],
  ];
  return `<section class="g-appendix">${tips}${qa}
    <h2>Keys</h2><table class="g-table g-keys">${keys.map(([key, action]) => `<tr><td><kbd>${key}</kbd></td><td>${action}</td></tr>`).join('')}</table>
  </section>`;
}

export function renderGuide(deck: DeckConfig, slides: Slide[]): string {
  const totalSeconds = slides.reduce((sum, slide) => sum + (slide.notes?.seconds ?? 0), 0);
  let elapsed = 0;
  const sections = sectionIndexes(slides);
  const blocks = slides
    .map((slide, index) => {
      const block = slideBlock(slide, index, slides.length, elapsed, sections[index]);
      elapsed += slide.notes?.seconds ?? 0;
      return block;
    })
    .join('');
  return `<main class="guide">${cover(deck, slides, totalSeconds)}<section class="g-slides">${blocks}</section>${appendix(deck.guide)}</main>`;
}
