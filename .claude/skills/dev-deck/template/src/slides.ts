import type { DeckConfig, Slide } from './types';

export const deck: DeckConfig = {
  title: 'Presentation',
  theme: 'ember',
  // Generic default. Replace with motifs from the project's domain (see SKILL.md → Backdrop motifs).
  backdrop: {
    hero: 'icosa',
    field: [
      { kind: 'solid', shape: 'tetra' }, { kind: 'solid', shape: 'cube' }, { kind: 'solid', shape: 'octa' },
      { kind: 'solid', shape: 'dodeca' }, { kind: 'solid', shape: 'cubocta' }, { kind: 'glyph', text: '{ }' },
    ],
  },
};

/**
 * The whole deck. One object per slide; `kind` picks the layout (see types.ts).
 * Strings are inserted as HTML. Titles split into animated words on spaces — keep them plain text.
 */
export const slides: Slide[] = [
  {
    kind: 'title',
    section: 'Intro',
    backdrop: 'hero',
    kicker: 'A talk by Your Name',
    title: 'Build talks like',
    accent: 'you build software',
    meta: ['Your Name', 'Conference 2026', 'November 26, 2026'],
  },
  {
    kind: 'stats',
    section: 'About me',
    transition: 'push',
    title: 'Your Name',
    cards: [
      { label: 'Engineering', value: 15, suffix: '+', unit: 'years', caption: 'Software engineering' },
      { label: 'Shipping', value: 42, unit: 'apps', caption: 'Products launched' },
      { label: 'Open source', value: 3200, suffix: '+', caption: 'GitHub stars' },
    ],
  },
  {
    kind: 'custom',
    section: 'History',
    label: 'Back in time',
    theme: 'theme-sky',
    backdrop: 'off',
    transition: 'zoom',
    html: `
      <div class="sky-clouds"></div>
      <h2 class="display lg sky-title r" style="--r:0">The web was once open</h2>
      <nav class="step-tabs r" style="--r:1">
        <span data-step-tab="0">01 Chat</span>
        <span data-step-tab="1">02 APIs &amp; data</span>
        <span data-step-tab="2">03 File sharing</span>
      </nav>
      <div class="polaroid" data-step-only="0" style="--rot:-5deg;left:260px;top:430px"><b>IRC</b><small>Anyone could connect</small></div>
      <div class="polaroid" data-step-only="0" style="--rot:4deg;left:900px;top:400px"><b>AIM</b><small>Away messages</small></div>
      <div class="polaroid" data-step-only="1" style="--rot:-3deg;left:300px;top:420px"><b>RSS</b><small>Follow anything</small></div>
      <div class="polaroid" data-step-only="1" style="--rot:5deg;left:880px;top:440px"><b>Open APIs</b><small>Build on anyone</small></div>
      <div class="polaroid" data-step-only="2" style="--rot:3deg;left:600px;top:420px"><b>P2P</b><small>Share directly</small></div>
      <div class="sky-grass"></div>`,
  },
  {
    kind: 'statement',
    section: 'Company',
    label: 'What we do',
    transition: 'shutter',
    wordmark: 'ACME',
    lead: 'We’re a',
    accent: '100% open source',
    tail: 'company serving creators.',
  },
  {
    kind: 'showcase',
    section: 'Product',
    label: 'The suite · 01 of 03',
    transition: 'rise',
    index: '01',
    tag: 'Image editing',
    title: 'PhotoApp',
    body: 'Layers, masks and brushes, plus AI tools that run on your machine.',
    chips: ['Raster', 'Layers', 'Local AI'],
    highlight: 'Open source',
    windows: [
      { title: 'PhotoApp' },
      { title: 'PhotoApp — Adjustments' },
      { title: 'PhotoApp — Layer styles' },
      { title: 'PhotoApp — Masks' },
    ],
  },
  {
    kind: 'showcase',
    section: 'Product',
    label: 'The suite · 02 of 03',
    transition: 'carousel',
    tint: 'accent2',
    index: '02',
    tag: 'Video editing',
    title: 'FilmApp',
    body: 'A timeline editor for everything from quick cuts to full features.',
    chips: ['Timeline', 'Color', 'Export'],
    highlight: 'Open source',
    windows: [{ title: 'FilmApp' }, { title: 'FilmApp — Color' }, { title: 'FilmApp — Keyframes' }],
  },
  {
    kind: 'bignumber',
    section: 'Community',
    label: 'Community apps',
    transition: 'rise',
    value: 296,
    suffix: '+',
    caption: 'apps are being built by the community',
    note: '(more on these later)',
    lit: 46,
  },
  {
    kind: 'list',
    section: 'Engineering',
    label: 'Why Rust',
    transition: 'push',
    title: 'Rust supports:',
    stepped: true,
    items: [
      { title: 'Long-tail operating systems', body: 'macOS, Windows, Linux, FreeBSD and more' },
      { title: 'Lots of architectures', body: 'x86-64, ARM64, RISC-V and more' },
      { title: 'Web / WASM deployment', body: 'The same app, running in the browser' },
    ],
  },
  {
    kind: 'image',
    section: 'Engineering',
    label: 'Our users',
    transition: 'zoom',
    accent: 'A quarter',
    rest: 'of our users are on Linux.',
  },
  {
    kind: 'screen',
    section: 'Pipeline',
    label: 'The pipeline',
    transition: 'rise',
    title: 'The App Factory',
    window: { title: 'factory.local/flow' },
  },
  {
    kind: 'closing',
    section: 'Thanks',
    label: 'Let’s go',
    transition: 'zoom',
    lead: 'Open apps, infra,',
    accent: 'protocols, and models.',
    links: ['Your Name', 'github.com/you', '@you'],
    logos: [
      { name: 'Figma' }, { name: 'Slack' }, { name: 'Notion' }, { name: 'Linear' }, { name: 'Discord' },
      { name: 'Canva' }, { name: 'Unity' }, { name: 'Xcode' }, { name: 'Jira' }, { name: 'Zoom' },
      { name: 'Reddit' }, { name: 'Excel' }, { name: 'Word' }, { name: 'Drive' },
    ],
  },
];
