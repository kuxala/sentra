import '@fontsource-variable/inter';
import '@fontsource-variable/inter-tight';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import './brand.css';
import './guide.css';
import { renderGuide } from './guide';
import { MotifField } from './backdrop';
import { renderSlide, sectionIndexes } from './render';
import { deck, slides } from './slides';
import { THEMES } from './types';
import type { Theme, Transition, TransitionMode } from './types';

const STAGE_WIDTH = 1600;
const STAGE_HEIGHT = 900;
const TRANSITION_MS = 800;
const MODES: TransitionMode[] = ['auto', 'fade', 'push', 'rise', 'zoom', 'shutter', 'carousel', 'cube', 'flip', 'depth', 'iris', 'blinds'];
/** Content starts building after the swap has mostly landed (two-phase: swap, then build). */
const BUILD_DELAY = '430ms';

interface PendingTransition {
  from: HTMLElement;
  to: HTMLElement;
  className: string;
  timer: number;
}

function element<T extends HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
}

function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked: settings just won't persist */
  }
}

const isMode = (value: string | null): value is TransitionMode => MODES.some((mode) => mode === value);
const pad = (value: number): string => String(value).padStart(2, '0');

const stage = element<HTMLDivElement>('#stage');
const slidesRoot = element<HTMLDivElement>('#slides');
const foot = element<HTMLElement>('#foot');
const grid = element<HTMLDivElement>('#grid');
const help = element<HTMLDivElement>('#help');
const total = slides.length;
// Routes: /guide (speaker guide) and /print (slides PDF); ?guide and ?print work too. Vite's SPA fallback serves them.
const params = new URLSearchParams(location.search);
const route = location.pathname.replace(/\/+$/, '');
const printMode = params.has('print') || route === '/print';
const guideMode = params.has('guide') || route === '/guide';

// Theme comes from deck config; `C` switches live (brand light ↔ dark for the room's lighting, then presets).
// The choice survives reloads for this browser session only, so the config stays the source of truth.
const isTheme = (value: string | null): value is Theme => THEMES.some((name) => name === value);
function readSessionTheme(): string | null {
  try {
    return sessionStorage.getItem('deck:theme');
  } catch {
    return null;
  }
}
const sessionTheme = readSessionTheme();
let theme: Theme = isTheme(sessionTheme) ? sessionTheme : deck.theme;
document.documentElement.dataset.theme = theme;
document.title = deck.title;

const sections = sectionIndexes(slides);
slidesRoot.innerHTML = slides.map((slide, index) => renderSlide(slide, { index, total, sectionIndex: sections[index] })).join('');
const slideElements = Array.from(slidesRoot.querySelectorAll<HTMLElement>('.slide'));

const storedMode = readSetting('deck:mode');
let mode: TransitionMode = isMode(storedMode) ? storedMode : 'auto';
let backdropOn = readSetting('deck:backdrop') !== 'off';
let current = parseHash();
let step = 0;
let pending: PendingTransition | null = null;
const backdrop = printMode || guideMode ? null : new MotifField(element<HTMLCanvasElement>('#backdrop'), deck.backdrop);

function parseHash(): number {
  const parsed = Number.parseInt(location.hash.slice(1), 10);
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed - 1, 0), total - 1) : 0;
}

function fit(): void {
  const scale = Math.min(innerWidth / STAGE_WIDTH, innerHeight / STAGE_HEIGHT);
  stage.style.transform = `translate(-50%, -50%) scale(${scale})`;
}

function resolvedTransition(index: number): Transition {
  return mode === 'auto' ? (slides[index].transition ?? 'fade') : mode;
}

function stepCount(slide: HTMLElement): number {
  const steps = Array.from(slide.querySelectorAll<HTMLElement>('[data-step],[data-step-only]')).map((node) =>
    Number(node.dataset.step ?? node.dataset.stepOnly),
  );
  return Math.max(0, ...steps);
}

/** Applies the current step; returns elements that just became visible (so their counters can run). */
function applyStep(slide: HTMLElement): HTMLElement[] {
  const revealed: HTMLElement[] = [];
  slide.querySelectorAll<HTMLElement>('[data-step]').forEach((node) => {
    const visible = Number(node.dataset.step) <= step;
    if (visible && !node.classList.contains('shown')) revealed.push(node);
    node.classList.toggle('shown', visible);
  });
  slide.querySelectorAll<HTMLElement>('[data-step-only]').forEach((node) => {
    node.classList.toggle('shown', Number(node.dataset.stepOnly) === step);
  });
  slide.querySelectorAll<HTMLElement>('[data-hl]').forEach((node) => {
    node.classList.toggle('hl', Number(node.dataset.hl) === step);
  });
  slide.querySelectorAll<HTMLElement>('[data-step-tab]').forEach((node) => {
    node.classList.toggle('current', Number(node.dataset.stepTab) === step);
  });
  return revealed;
}

function easeOutExpo(progress: number): number {
  return progress === 1 ? 1 : 1 - 2 ** (-10 * progress);
}

/** Counts up every visible [data-count] inside `root` (skips ones still hidden behind a step). */
function runCounters(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('[data-count]').forEach((node) => {
    if (node.closest('[data-step]:not(.shown)')) return;
    const target = Number(node.dataset.count);
    const started = performance.now();
    const tick = (now: number): void => {
      const progress = Math.min((now - started) / 1400, 1);
      node.textContent = Math.round(target * easeOutExpo(progress)).toLocaleString('en-US');
      if (progress < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** Thumbnails and print show final numbers instead of animating from 0. */
function settleCounters(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('[data-count]').forEach((node) => {
    node.textContent = Number(node.dataset.count).toLocaleString('en-US');
  });
}

function finishTransition(): void {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending.from.classList.remove('leave', pending.className);
  pending.to.classList.remove('enter', pending.className);
  pending = null;
}

function syncBackdrop(): void {
  backdrop?.setEnabled(backdropOn);
  const slide = slides[current];
  backdrop?.setBackdrop(slide.backdrop ?? (slide.kind === 'scene' ? 'off' : 'field'));
}

function go(target: number, fromEnd = false): void {
  if (target < 0 || target >= total || target === current) return;
  finishTransition();
  const from = slideElements[current];
  const to = slideElements[target];
  const direction = target > current ? 1 : -1;
  const className = `t-${resolvedTransition(target)}`;
  stage.style.setProperty('--dir', String(direction));
  from.classList.remove('is-active');
  from.classList.add('leave', className);
  to.style.setProperty('--build', BUILD_DELAY);
  to.classList.add('is-active', 'enter', className);
  pending = { from, to, className, timer: window.setTimeout(finishTransition, TRANSITION_MS) };

  current = target;
  step = fromEnd ? stepCount(to) : 0;
  applyStep(to);
  runCounters(to);
  backdrop?.nudge(direction);
  syncBackdrop();
  history.replaceState(null, '', `#${current + 1}`);
  renderFooter();
}

function next(): void {
  if (step < stepCount(slideElements[current])) {
    step += 1;
    applyStep(slideElements[current]).forEach(runCounters);
    return;
  }
  go(current + 1);
}

function previous(): void {
  if (step > 0) {
    step -= 1;
    applyStep(slideElements[current]);
    return;
  }
  go(current - 1, true);
}

function renderFooter(): void {
  const segments = slides
    .map((_, index) => {
      const state = index === current ? 'current' : index < current ? 'past' : '';
      return `<button class="segment ${state}" data-go="${index}" aria-label="Slide ${index + 1}"></button>`;
    })
    .join('');
  const transitionLabel = mode === 'auto' ? `auto · ${resolvedTransition(current)}` : mode;
  foot.innerHTML = `
    <span class="count"><b>${pad(current + 1)}</b> / ${pad(total)}<span class="section">${slides[current].section}</span></span>
    <div class="progress">${segments}</div>
    <button class="control ${backdropOn ? '' : 'off'}" data-action="backdrop"><b>B</b>Backdrop</button>
    <button class="control" data-action="mode"><b>T</b>${transitionLabel}</button>
    <button class="control" data-action="theme"><b>C</b>${theme}</button>
    <button class="control" data-action="grid"><b>G</b>Grid</button>
    <button class="control" data-action="help">?</button>
    <button class="control" data-action="previous">←</button>
    <button class="control" data-action="next">→</button>`;
}

function toggleBackdrop(): void {
  backdropOn = !backdropOn;
  writeSetting('deck:backdrop', backdropOn ? 'on' : 'off');
  syncBackdrop();
  renderFooter();
}

function cycleMode(): void {
  mode = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
  writeSetting('deck:mode', mode);
  renderFooter();
}

function cycleTheme(): void {
  theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  document.documentElement.dataset.theme = theme;
  try {
    sessionStorage.setItem('deck:theme', theme);
  } catch {
    /* storage blocked: the switch still works, it just won't survive a reload */
  }
  backdrop?.refreshColors();
  renderFooter();
}

function openGrid(): void {
  const columns = 4;
  const thumbWidth = (Math.min(innerWidth, 1800) - 96 - (columns - 1) * 24) / columns;
  grid.style.setProperty('--thumb-scale', String(thumbWidth / STAGE_WIDTH));
  grid.innerHTML = `<div class="grid-inner">${slides
    .map(
      (slide, index) => `<button class="thumb ${index === current ? 'current' : ''}" data-go="${index}">
        <div class="thumb-frame"><div class="thumb-stage">${renderSlide(slide, { index, total, sectionIndex: sections[index] })}</div></div>
        <span class="mono">${pad(index + 1)} · ${slide.section}</span>
      </button>`,
    )
    .join('')}</div>`;
  settleCounters(grid);
  grid.hidden = false;
  grid.querySelector('.thumb.current')?.scrollIntoView({ block: 'center' });
}

function openHelp(): void {
  const keys: Array<[string, string]> = [
    ['→ / Space', 'Next step or slide'],
    ['←', 'Previous'],
    ['Home / End', 'First / last slide'],
    ['G', 'Grid overview'],
    ['T', 'Cycle transition mode'],
    ['C', 'Next colour theme (brand light ↔ dark first)'],
    ['B', 'Toggle backdrop motifs'],
    ['F', 'Fullscreen'],
    ['Esc', 'Close overlay'],
  ];
  help.innerHTML = `<div class="help-card"><h3 class="display">Keys</h3>${keys
    .map(([key, action]) => `<div class="help-row"><kbd>${key}</kbd><span>${action}</span></div>`)
    .join('')}<p class="mono">Speaker guide: <b>/guide</b> (or speaker-guide.pdf) · Slides PDF: <b>/print</b> then ⌘P</p></div>`;
  help.hidden = false;
}

function closeOverlays(): void {
  grid.hidden = true;
  help.hidden = true;
}

function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen();
}

function handleAction(target: HTMLElement): void {
  if (target.classList.contains('overlay') || target.classList.contains('grid-inner')) {
    closeOverlays();
    return;
  }
  const goTo = target.closest<HTMLElement>('[data-go]');
  if (goTo) {
    closeOverlays();
    go(Number(goTo.dataset.go));
    return;
  }
  const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
  if (action === 'backdrop') toggleBackdrop();
  if (action === 'mode') cycleMode();
  if (action === 'theme') cycleTheme();
  if (action === 'grid') openGrid();
  if (action === 'help') openHelp();
  if (action === 'previous') previous();
  if (action === 'next') next();
}

function handleKey(event: KeyboardEvent): void {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const key = event.key.toLowerCase();
  if (!grid.hidden || !help.hidden) {
    if (key === 'escape' || key === 'g' || key === '?') closeOverlays();
    return;
  }
  const actions: Record<string, () => void> = {
    arrowright: next,
    arrowdown: next,
    ' ': next,
    pagedown: next,
    arrowleft: previous,
    arrowup: previous,
    pageup: previous,
    home: () => go(0),
    end: () => go(total - 1),
    g: openGrid,
    t: cycleMode,
    c: cycleTheme,
    b: toggleBackdrop,
    f: toggleFullscreen,
    '?': openHelp,
  };
  const action = actions[key];
  if (!action) return;
  event.preventDefault();
  action();
}

if (guideMode) {
  // A4 portrait for the guide; overrides the 16:9 @page used by ?print.
  const page = document.createElement('style');
  page.textContent = '@page { size: A4; margin: 14mm 12mm; }';
  document.head.append(page);
  document.body.classList.add('guide-mode');
  document.body.insertAdjacentHTML('beforeend', renderGuide(deck, slides));
  settleCounters(document.body);
} else if (printMode) {
  document.body.classList.add('print');
  slideElements.forEach((slide) => slide.classList.add('is-static'));
  settleCounters(slidesRoot);
} else {
  slideElements[current].classList.add('is-active');
  applyStep(slideElements[current]);
  runCounters(slideElements[current]);
  syncBackdrop();
  renderFooter();
  fit();
  addEventListener('resize', fit);
  addEventListener('keydown', handleKey);
  addEventListener('hashchange', () => go(parseHash()));
  let hideControls = 0;
  addEventListener('mousemove', () => {
    foot.classList.add('reveal');
    clearTimeout(hideControls);
    hideControls = window.setTimeout(() => foot.classList.remove('reveal'), 2500);
  });
  document.addEventListener('click', (event) => {
    if (event.target instanceof HTMLElement) handleAction(event.target);
  });
}
