export type Transition =
  | 'fade' | 'push' | 'shutter' | 'zoom' | 'carousel' | 'rise'
  /** card transitions: the slide becomes a physical card (scaled, shadowed) over a still backdrop */
  | 'cube' | 'flip' | 'depth'
  /** mask transitions: circular portal / venetian blinds — good for entering a themed era */
  | 'iris' | 'blinds';
export type TransitionMode = 'auto' | Transition;
export type Tint = 'accent' | 'accent2' | 'accent3';
/** Backdrop per slide: drifting motif field, field + one big hero shape, or hidden (themed slides). */
export type Backdrop = 'field' | 'hero' | 'off';

/** Wireframe solids the backdrop can draw. Pick ones that mean something for the project. */
export type SolidName =
  | 'tetra' | 'cube' | 'octa' | 'icosa' | 'dodeca' | 'cubocta'
  | 'globe' | 'coin' | 'cylinder' | 'bars' | 'chip' | 'pyramid' | 'ring'
  | 'stack' | 'clock' | 'eye';

export interface SolidMotif {
  kind: 'solid';
  shape: SolidName;
}

/** Outlined text spinning around its vertical axis: currency signs, symbols, short tokens (`{}`, `$`, `AI`). */
export interface GlyphMotif {
  kind: 'glyph';
  text: string;
}

export type Motif = SolidMotif | GlyphMotif;

export interface BackdropConfig {
  /** Drawn round-robin across the field. */
  field: Motif[];
  /** Big shape shown on `backdrop: 'hero'` slides. */
  hero: SolidName;
  /** Number of motifs in the side margins. Default 8 — more gets distracting. */
  count?: number;
}
/** `brand` / `brand-dark` = the project's own palette (light and dark), defined in src/brand.css. Presets follow. */
export const THEMES = ['brand', 'brand-dark', 'ember', 'terminal', 'blueprint', 'synth', 'riso'] as const;
export type Theme = (typeof THEMES)[number];

/** What to say on a slide. Rendered by `?guide` into the speaker guide (print → PDF). */
export interface SpeakerNotes {
  /** Target time on this slide. The guide sums these into a run-of-show. */
  seconds: number;
  /** What this slide must achieve, in one line. */
  goal: string;
  /** Lines to say, in order. On stepped slides, one line per → press is easiest to rehearse. */
  say: string[];
  /** Stage directions: presses, pauses, where to look. */
  cues?: string[];
  /** The sentence that hands off to the next slide. */
  bridge?: string;
  /** Pre-marked cut: if you're behind, skip this slide silently (never announce it). */
  cutIfBehind?: boolean;
}

export interface QaItem {
  question: string;
  answer: string;
}

export interface SpeakerGuide {
  /** The one sentence the audience should leave with. */
  thesis: string;
  audience: string;
  tips: string[];
  qa: QaItem[];
}

export interface DeckConfig {
  /** Browser tab title — visible in the address/tab bar while presenting. */
  title: string;
  theme: Theme;
  backdrop: BackdropConfig;
  /** Speaker name shown on the guide cover. */
  speaker?: string;
  guide?: SpeakerGuide;
}

interface SlideBase {
  /** Shown top-left after the slide number and in the footer. Group slides into sections. */
  section: string;
  /** Top-right header text. Defaults to `section`. */
  label?: string;
  /** Used when transition mode is `auto`. Defaults to `fade`. */
  transition?: Transition;
  /** Colour of tags/chips on this slide. Defaults to `accent`. */
  tint?: Tint;
  backdrop?: Backdrop;
  /** Small mono source line at the bottom of data slides: `SIPRI · 2025 actuals · current US$`. */
  source?: string;
  notes?: SpeakerNotes;
}

export interface AppWindow {
  title: string;
  /** Path under /public, e.g. `/shots/editor.png`. Omit for a placeholder. */
  src?: string;
  /** Looping demo clip (mp4/webm under /public) — plays muted inside the window, overrides `src`. */
  video?: string;
}

export interface StatCard {
  label: string;
  prefix?: string;
  value: number;
  suffix?: string;
  unit?: string;
  caption: string;
}

export interface ListItem {
  title: string;
  body: string;
}

export interface Logo {
  name: string;
  /** Image path under /public. Omit to render the name's first letters. */
  src?: string;
}

export interface TitleSlide extends SlideBase {
  kind: 'title';
  kicker: string;
  title: string;
  accent: string;
  meta: string[];
}

export interface StatementSlide extends SlideBase {
  kind: 'statement';
  wordmark?: string;
  lead: string;
  accent: string;
  tail: string;
}

export interface StatsSlide extends SlideBase {
  kind: 'stats';
  title: string;
  cards: StatCard[];
  /** One card per → press, each with its own count-up. */
  stepped?: boolean;
}

export interface BigNumberSlide extends SlideBase {
  kind: 'bignumber';
  prefix?: string;
  value: number;
  suffix?: string;
  caption: string;
  note?: string;
  /** How many tiles in the 22×12 grid light up. */
  lit?: number;
}

export interface ShowcaseSlide extends SlideBase {
  kind: 'showcase';
  /** Giant outlined numeral behind the title, e.g. `01`. */
  index?: string;
  tag: string;
  title: string;
  body: string;
  chips: string[];
  /** Extra chip drawn in the slide tint, e.g. `Open source`. */
  highlight?: string;
  /** First window is the main one; up to 3 more stack on the right. */
  windows: AppWindow[];
}

export interface ListSlide extends SlideBase {
  kind: 'list';
  title: string;
  items: ListItem[];
  /** Reveal one row per → press. */
  stepped?: boolean;
}

export interface FlowNode {
  title: string;
  body: string;
}

/** Left-to-right pipeline: boxes joined by animated dashed arrows. */
export interface FlowSlide extends SlideBase {
  kind: 'flow';
  title: string;
  nodes: FlowNode[];
  /** Reveal one node per → press. */
  stepped?: boolean;
}

export interface ImageStatementSlide extends SlideBase {
  kind: 'image';
  accent: string;
  rest: string;
  image?: string;
}

export interface ScreenSlide extends SlideBase {
  kind: 'screen';
  title: string;
  window: AppWindow;
}

export interface ClosingSlide extends SlideBase {
  kind: 'closing';
  lead: string;
  accent: string;
  links: string[];
  logos: Logo[];
}

/** Code in an editor window: lines build in, then each → moves the highlight to the next group. */
export interface CodeSlide extends SlideBase {
  kind: 'code';
  title: string;
  /** Window title, e.g. `apps/daemon/scoring.py`. */
  file: string;
  /** Lowercase keywords to colour (language-agnostic highlighter). Defaults to common TS/Python/Rust keywords. */
  keywords?: string[];
  code: string;
  /** 1-based line numbers to highlight; one group per step (first group shows on arrival). */
  highlights?: number[][];
  /** One sentence under the window. */
  caption?: string;
}

export interface Layer {
  name: string;
  items: LayerItem[];
}

export interface LayerItem {
  title: string;
  /** Mono sub-label: stack, port, protocol. */
  meta?: string;
}

/** Architecture as stacked layers (top = user-facing, bottom = storage). One layer per → press. */
export interface LayersSlide extends SlideBase {
  kind: 'layers';
  title: string;
  layers: Layer[];
  stepped?: boolean;
}

/** Full-bleed art for scenes. Each is drawn in CSS — no image assets. */
export type ScenePreset = 'sky' | 'night' | 'desk' | 'paper' | 'blueprint' | 'crt';

export interface SceneCard {
  title: string;
  /** Mono line under the title (time, source, label). */
  caption?: string;
  /** Image path under /public. Omit for a text card. */
  src?: string;
  /** Looping clip under /public; plays muted. Overrides `src`. */
  video?: string;
}

/** A themed world for one beat — an era, a place, a mood — with floating glossy cards. Breaks the house style on purpose. */
export interface SceneSlide extends SlideBase {
  kind: 'scene';
  scene: ScenePreset;
  title: string;
  subtitle?: string;
  /** Up to 5, laid out in an arc under the title. */
  cards: SceneCard[];
  /** One card per → press. */
  stepped?: boolean;
}

/** Question, then → reveals a huge answer ("No.") while the question dims. */
export interface VerdictSlide extends SlideBase {
  kind: 'verdict';
  question: string;
  answer: string;
  /** `reveal`: answer fades in with a brush underline. `stamp`: rubber-stamp slam. */
  style?: 'reveal' | 'stamp';
}

/** Free-form HTML. Use `theme` for era-break slides (see `.theme-sky` in styles.css). */
export interface CustomSlide extends SlideBase {
  kind: 'custom';
  theme?: string;
  header?: boolean;
  html: string;
}

export type Slide =
  | TitleSlide
  | StatementSlide
  | VerdictSlide
  | SceneSlide
  | StatsSlide
  | BigNumberSlide
  | ShowcaseSlide
  | ListSlide
  | FlowSlide
  | CodeSlide
  | LayersSlide
  | ImageStatementSlide
  | ScreenSlide
  | ClosingSlide
  | CustomSlide;
