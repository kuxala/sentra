import type {
  AppWindow,
  BigNumberSlide,
  ClosingSlide,
  CodeSlide,
  LayersSlide,
  FlowSlide,
  ImageStatementSlide,
  ListSlide,
  ScreenSlide,
  ShowcaseSlide,
  Slide,
  StatementSlide,
  StatsSlide,
  TitleSlide,
  SceneSlide,
  VerdictSlide,
} from './types';

interface SlideContext {
  index: number;
  total: number;
  /** Order of this slide's section in the deck; sections rotate through accent colours. */
  sectionIndex?: number;
}

const SECTION_TINTS = ['accent', 'accent2', 'accent3'] as const;

const pad = (value: number): string => String(value).padStart(2, '0');

/** Staggered fade-up-unblur entrance. `order` sets the delay slot. */
const reveal = (order: number, className = ''): string => `class="r ${className}" style="--r:${order}"`;

/** Per-letter rise for display type: letters lift in tilted and muted, then settle. `start` = running letter index. Plain text only. */
function splitWords(text: string, start = 0): string {
  let letter = start;
  return text
    .split(' ')
    .map((word) => `<span class="w">${Array.from(word).map((char) => `<span style="--w:${letter++}">${char}</span>`).join('')}</span>`)
    .join(' ');
}

const letterCount = (text: string): number => Array.from(text.replace(/ /g, '')).length;

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const ICONS = [
  '<path d="M30 5 L54 28 L30 55 L6 28 Z M30 5 L36 31 L30 55 M6 28 L36 31 L54 28"/><g><circle cx="30" cy="5"/><circle cx="54" cy="28"/><circle cx="30" cy="55"/><circle cx="6" cy="28"/><circle cx="36" cy="31"/></g>',
  '<path d="M30 6 L52 20 L46 48 L14 48 L8 20 Z M30 6 L30 30 L52 20 M30 30 L46 48 M30 30 L14 48 M30 30 L8 20"/><g><circle cx="30" cy="6"/><circle cx="52" cy="20"/><circle cx="46" cy="48"/><circle cx="14" cy="48"/><circle cx="8" cy="20"/><circle cx="30" cy="30"/></g>',
  '<path d="M14 14 L44 10 L48 40 L18 46 Z M14 14 L18 46 M44 10 L48 40"/><g><circle cx="14" cy="14"/><circle cx="44" cy="10"/><circle cx="48" cy="40"/><circle cx="18" cy="46"/></g>',
];

const icon = (index: number): string =>
  `<svg class="poly-icon" viewBox="0 0 60 60">${ICONS[index % ICONS.length]}</svg>`;

function header(slide: Slide, context: SlideContext): string {
  return `<header class="head">
    <span><b>${pad(context.index + 1)}</b><i class="dash"></i>${slide.section}</span>
    <span>${slide.label ?? slide.section} · ${pad(context.index + 1)}/${pad(context.total)}</span>
  </header>`;
}

function appWindow(window: AppWindow, className: string, order: number): string {
  const body = window.video
    ? `<video src="${window.video}" autoplay muted loop playsinline></video>`
    : window.src
      ? `<img src="${window.src}" alt="${window.title}" />`
      : `<div class="win-placeholder"><span>${window.title}</span></div>`;
  return `<figure ${reveal(order, `win ${className}`)}>
    <div class="win-bar"><i></i><i></i><i></i><span>${window.title}</span></div>${body}
  </figure>`;
}

function title(slide: TitleSlide): string {
  const meta = slide.meta.map((item) => `<span><i class="diamond"></i>${item}</span>`).join('');
  return `<div class="title-layout">
    <div ${reveal(0, 'kicker')}>${slide.kicker}</div>
    <h1 class="display xl">${splitWords(slide.title)}<br /><span class="accent">${splitWords(slide.accent, letterCount(slide.title))}</span></h1>
    <div ${reveal(5, 'meta')}>${meta}</div>
    <div class="rule"></div>
  </div>`;
}

function statement(slide: StatementSlide): string {
  const leadWords = letterCount(slide.lead);
  const accentWords = letterCount(slide.accent);
  return `<div class="statement-layout">
    ${slide.wordmark ? `<div ${reveal(0, 'wordmark')}>${slide.wordmark}</div>` : ''}
    <h2 class="display lg">${splitWords(slide.lead)} <span class="accent">${splitWords(slide.accent, leadWords)}</span> ${splitWords(slide.tail, leadWords + accentWords)}</h2>
  </div>`;
}

const DEFAULT_KEYWORDS = [
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'in', 'of', 'import', 'from', 'export',
  'async', 'await', 'class', 'new', 'def', 'self', 'and', 'or', 'not', 'None', 'True', 'False', 'true', 'false', 'null',
  'fn', 'pub', 'mut', 'impl', 'struct', 'enum', 'match', 'use', 'type', 'interface', 'with', 'as', 'yield', 'lambda',
];

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Tiny language-agnostic highlighter: comments, strings, numbers, keywords. Good enough for slides. */
function highlightLine(line: string, keywords: ReadonlySet<string>): string {
  const pattern = /(\/\/.*$|#.*$|--.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)/g;
  let out = '';
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    const index = match.index ?? 0;
    out += escapeHtml(line.slice(last, index));
    const [token, comment, text, number, word] = match;
    if (comment) out += `<span class="tok-comment">${escapeHtml(token)}</span>`;
    else if (text) out += `<span class="tok-string">${escapeHtml(token)}</span>`;
    else if (number) out += `<span class="tok-number">${token}</span>`;
    else if (word && keywords.has(word)) out += `<span class="tok-keyword">${token}</span>`;
    else if (word && line[index + token.length] === '(') out += `<span class="tok-call">${token}</span>`;
    else out += escapeHtml(token);
    last = index + token.length;
  }
  return out + escapeHtml(line.slice(last));
}

function code(slide: CodeSlide): string {
  const keywords = new Set(slide.keywords ?? DEFAULT_KEYWORDS);
  const groups = slide.highlights ?? [];
  const lines = slide.code.replace(/^\n+|\s+$/g, '').split('\n').map((line, lineIndex) => {
    const number = lineIndex + 1;
    const group = groups.findIndex((members) => members.includes(number));
    const attributes = group >= 0 ? ` data-hl="${group}"` : '';
    return `<div class="code-line" style="--l:${lineIndex}"${attributes}><i>${number}</i><span>${highlightLine(line, keywords) || ' '}</span></div>`;
  });
  // invisible step markers drive the highlight groups through the normal step engine
  const markers = groups.map((_, group) => `<i class="hl-step" data-step-only="${group}"></i>`).join('');
  return `<h2 class="display md code-title">${splitWords(slide.title)}</h2>
  <figure ${reveal(2, 'win code-win')}>
    <div class="win-bar"><i></i><i></i><i></i><span>${slide.file}</span></div>
    <div class="code-body">${lines.join('')}</div>${markers}
  </figure>
  ${slide.caption ? `<p ${reveal(4, 'body code-caption')}>${slide.caption}</p>` : ''}`;
}

function layers(slide: LayersSlide): string {
  const rows = slide.layers
    .map((layer, layerIndex) => {
      const attributes = slide.stepped ? `data-step="${layerIndex}" class="layer"` : reveal(layerIndex + 2, 'layer');
      const items = layer.items
        .map((item) => `<div class="layer-item"><b>${item.title}</b>${item.meta ? `<span>${item.meta}</span>` : ''}</div>`)
        .join('');
      return `<div ${attributes}><span class="layer-name">${layer.name}</span><div class="layer-items">${items}</div></div>`;
    })
    .join('');
  return `<h2 class="display md">${splitWords(slide.title)}</h2><div class="layers">${rows}</div>`;
}

// [left, top, rotation] for up to 5 cards — a loose arc under the title.
const SCENE_SLOTS: ReadonlyArray<readonly [number, number, number]> = [
  [150, 400, -5], [450, 500, 3], [880, 420, -2], [1170, 480, 4], [660, 600, -3],
];

function scene(slide: SceneSlide, context: SlideContext): string {
  const random = seeded(context.index + 11);
  const cards = slide.cards.slice(0, SCENE_SLOTS.length).map((card, cardIndex) => {
    const [left, top, rotation] = SCENE_SLOTS[cardIndex];
    const media = card.video
      ? `<video src="${card.video}" autoplay muted loop playsinline></video>`
      : card.src
        ? `<img src="${card.src}" alt="" />`
        : '';
    const text = `<div class="scene-card-text"><b>${card.title}</b>${card.caption ? `<span>${card.caption}</span>` : ''}</div>`;
    const step = slide.stepped ? ` data-step="${cardIndex}"` : '';
    const style = `left:${left}px;top:${top}px;--rot:${rotation}deg;--i:${cardIndex};--bob:${(4.5 + random() * 2.5).toFixed(1)}s`;
    return `<figure class="scene-card${media ? ' has-media' : ''}"${step} style="${style}">${media}${text}</figure>`;
  });
  return `<div class="scene-art"><i class="scene-layer-a"></i><i class="scene-layer-b"></i><i class="scene-ground"></i></div>
  <div class="scene-copy">
    <h2 class="display lg scene-title">${splitWords(slide.title)}</h2>
    ${slide.subtitle ? `<p ${reveal(3, 'scene-subtitle')}>${slide.subtitle}</p>` : ''}
  </div>
  <div class="scene-cards">${cards.join('')}</div>`;
}

function verdict(slide: VerdictSlide): string {
  const brush = '<svg class="brush" viewBox="0 0 400 40" preserveAspectRatio="none"><path d="M6 28 C 90 12, 230 8, 394 18" /></svg>';
  return `<div class="verdict-layout verdict-${slide.style ?? 'reveal'}">
    <h2 class="display lg verdict-question">${splitWords(slide.question)}</h2>
    <div class="verdict-answer" data-step="1"><span class="display">${slide.answer}</span>${slide.style === 'stamp' ? '' : brush}</div>
  </div>`;
}

function stats(slide: StatsSlide): string {
  const cards = slide.cards
    .map(
      (card, cardIndex) => `<article ${slide.stepped ? `data-step="${cardIndex}" class="stat-card"` : reveal(cardIndex + 2, 'stat-card')}>
        <div class="stat-top"><span class="tinted mono">${pad(cardIndex + 1)} · ${card.label}</span>${icon(cardIndex)}</div>
        <div class="stat-value"><span class="stat-num">${card.prefix ?? ''}<span data-count="${card.value}">0</span>${card.suffix ?? ''}</span>${card.unit ? `<span class="stat-unit">${card.unit}</span>` : ''}</div>
        <div class="stat-caption">${card.caption}</div>
      </article>`,
    )
    .join('');
  return `<h2 class="display md">${splitWords(slide.title)}</h2><div class="stat-row">${cards}</div>`;
}

function bigNumber(slide: BigNumberSlide, context: SlideContext): string {
  const random = seeded(context.index + 7);
  const colors = ['var(--tile-1)', 'var(--tile-2)', 'var(--tile-3)', 'var(--tile-4)', 'var(--tile-5)'];
  const lit = slide.lit ?? 40;
  const total = 22 * 12;
  const litSet = new Set<number>();
  while (litSet.size < Math.min(lit, total)) litSet.add(Math.floor(random() * total));
  const tiles = Array.from({ length: total }, (_, tileIndex) => {
    if (!litSet.has(tileIndex)) return '<i class="tile"></i>';
    const color = colors[Math.floor(random() * colors.length)];
    const delay = Math.round(300 + random() * 1400);
    return `<i class="tile on" style="--c:${color};--d:${delay}ms"></i>`;
  }).join('');
  return `<div class="bignumber-layout">
    <div>
      <div class="display giant accent">${slide.prefix ?? ''}<span data-count="${slide.value}">0</span>${slide.suffix ?? ''}</div>
      <p ${reveal(2, 'display caption')}>${slide.caption}</p>
      ${slide.note ? `<p ${reveal(3, 'mono note')}>${slide.note}</p>` : ''}
    </div>
    <div ${reveal(1, 'tiles')}>${tiles}</div>
  </div>`;
}

function showcase(slide: ShowcaseSlide): string {
  const chips = slide.chips.map((chip) => `<span class="chip">${chip}</span>`).join('');
  const [main, ...side] = slide.windows;
  const windows = [
    main ? appWindow(main, 'slot-main', 3) : '',
    ...side.slice(0, 3).map((window, sideIndex) => appWindow(window, `slot-${sideIndex + 1}`, 4 + sideIndex)),
  ].join('');
  return `${slide.index ? `<div class="outline-index">${slide.index}</div>` : ''}
  <div class="showcase-layout">
    <div class="showcase-copy">
      <div ${reveal(0, 'tag')}>${slide.tag}</div>
      <h2 class="display lg">${splitWords(slide.title)}</h2>
      <p ${reveal(2, 'body')}>${slide.body}</p>
      <div ${reveal(3, 'chips')}>${chips}${slide.highlight ? `<span class="chip chip-hl">${slide.highlight}</span>` : ''}</div>
    </div>
    <div class="windows">${windows}</div>
  </div>`;
}

function list(slide: ListSlide): string {
  const rows = slide.items
    .map((item, itemIndex) => {
      const animation = slide.stepped ? `data-step="${itemIndex}" class="row"` : reveal(itemIndex + 2, 'row');
      return `<article ${animation}>
        <span class="row-num mono">${pad(itemIndex + 1)}</span>
        <div><h3>${item.title}</h3><p>${item.body}</p></div>
        ${icon(itemIndex)}
      </article>`;
    })
    .join('');
  return `<h2 class="display md">${splitWords(slide.title)}</h2><div class="rows">${rows}</div>`;
}

function flow(slide: FlowSlide): string {
  const nodes = slide.nodes
    .map((node, nodeIndex) => {
      const nodeAttributes = slide.stepped ? `data-step="${nodeIndex}" class="flow-node"` : reveal(nodeIndex + 2, 'flow-node');
      const linkAttributes = slide.stepped ? `data-step="${nodeIndex}" class="flow-link"` : reveal(nodeIndex + 2, 'flow-link');
      return `${nodeIndex > 0 ? `<i ${linkAttributes}></i>` : ''}<article ${nodeAttributes}>
        <span class="mono tinted">${pad(nodeIndex + 1)}</span><h3>${node.title}</h3><p>${node.body}</p>
      </article>`;
    })
    .join('');
  return `<h2 class="display md">${splitWords(slide.title)}</h2><div class="flow">${nodes}</div>`;
}

function imageStatement(slide: ImageStatementSlide): string {
  const visual = slide.image
    ? `<img src="${slide.image}" alt="" />`
    : `<svg class="poly-icon hero-icon" viewBox="0 0 60 60">${ICONS[0]}</svg>`;
  return `<div class="image-layout">
    <div>
      <div class="display huge accent">${splitWords(slide.accent)}</div>
      <div class="display md">${splitWords(slide.rest, letterCount(slide.accent))}</div>
    </div>
    <div ${reveal(3, 'image-visual')}>${visual}</div>
  </div>`;
}

function screen(slide: ScreenSlide): string {
  return `<h2 class="display md screen-title">${splitWords(slide.title)}</h2>${appWindow(slide.window, 'slot-screen', 2)}`;
}

// [left, top, size] on the 1600×900 stage — clears the header (top) and the centred headline band.
const LOGO_SLOTS: ReadonlyArray<readonly [number, number, number]> = [
  [110, 150, 110], [330, 190, 92], [560, 135, 104], [850, 160, 120], [1100, 130, 96], [1310, 175, 112], [1460, 300, 90],
  [70, 380, 92], [150, 610, 120], [420, 690, 100], [660, 620, 92], [910, 700, 112], [1160, 630, 104], [1400, 640, 118],
  [1470, 470, 86], [250, 460, 80],
];

function closing(slide: ClosingSlide, context: SlideContext): string {
  const random = seeded(context.index + 3);
  const logos = slide.logos
    .slice(0, LOGO_SLOTS.length)
    .map((logo, logoIndex) => {
      const [left, top, size] = LOGO_SLOTS[logoIndex];
      const content = logo.src ? `<img src="${logo.src}" alt="${logo.name}" />` : logo.name;
      const delay = Math.round(200 + random() * 700);
      const long = !logo.src && logo.name.length > 4 ? ' long' : '';
      return `<div class="logo${long}" style="left:${left}px;top:${top}px;--s:${size}px;--d:${delay}ms;--bob:${(4 + random() * 3).toFixed(1)}s">${content}</div>`;
    })
    .join('');
  const links = slide.links.map((link) => `<span><i class="diamond"></i>${link}</span>`).join('');
  return `<div class="logos">${logos}</div>
  <div class="closing-layout">
    <h2 class="display lg">${splitWords(slide.lead)}<br /><span class="accent">${splitWords(slide.accent, letterCount(slide.lead))}</span></h2>
    <div ${reveal(6, 'meta')}>${links}</div>
  </div>`;
}

function body(slide: Slide, context: SlideContext): string {
  switch (slide.kind) {
    case 'title':
      return title(slide);
    case 'statement':
      return statement(slide);
    case 'code':
      return code(slide);
    case 'layers':
      return layers(slide);
    case 'scene':
      return scene(slide, context);
    case 'verdict':
      return verdict(slide);
    case 'stats':
      return stats(slide);
    case 'bignumber':
      return bigNumber(slide, context);
    case 'showcase':
      return showcase(slide);
    case 'list':
      return list(slide);
    case 'flow':
      return flow(slide);
    case 'image':
      return imageStatement(slide);
    case 'screen':
      return screen(slide);
    case 'closing':
      return closing(slide, context);
    case 'custom':
      return slide.html;
    default: {
      const unreachable: never = slide;
      return unreachable;
    }
  }
}

/** Section order by first appearance, so each chapter gets its own accent colour. */
export function sectionIndexes(slides: Slide[]): number[] {
  const order = new Map<string, number>();
  return slides.map((slide) => {
    if (!order.has(slide.section)) order.set(slide.section, order.size);
    return order.get(slide.section) ?? 0;
  });
}

export function renderSlide(slide: Slide, context: SlideContext): string {
  const theme = slide.kind === 'custom' && slide.theme ? slide.theme : '';
  const showHeader = !(slide.kind === 'custom' && slide.header === false);
  const sceneClass = slide.kind === 'scene' ? `on-scene scene-${slide.scene} scene-tone-${slide.scene === 'paper' ? 'light' : 'dark'}` : '';
  const tint = slide.tint ?? SECTION_TINTS[(context.sectionIndex ?? 0) % SECTION_TINTS.length];
  return `<section class="slide kind-${slide.kind} tint-${tint} ${theme} ${sceneClass}" data-index="${context.index}">
    ${showHeader ? header(slide, context) : ''}
    ${body(slide, context)}
    ${slide.source ? `<p class="source">${slide.source}</p>` : ''}
  </section>`;
}
