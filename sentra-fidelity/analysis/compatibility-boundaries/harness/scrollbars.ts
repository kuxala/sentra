import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { arch, platform, release } from 'node:os';
import { chromium } from 'playwright';
import { chromeExecutable } from './capture.js';

const HERE = resolve(import.meta.dirname, '..');

interface ScrollbarReading {
  label: string;
  headless: boolean;
  scrollbarCssWidth: string;
  rootGutterWithForcedScroll: number;
  divGutter: number;
  scrollbarGutterSupported: boolean;
  screenshot: string | null;
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html{overflow-y:scroll}
body{margin:0;padding:8px;font:16px monospace}
#box{width:200px;height:120px;overflow:scroll;border:1px solid #000}
#tall{width:400px;height:600px}
</style></head><body><div id="box"><div id="tall">scroll</div></div></body></html>`;

async function read(label: string, headless: boolean, flags: string[], executable: string, out: string): Promise<ScrollbarReading> {
  const browser = await chromium.launch({ executablePath: executable, headless, args: flags });
  try {
    const context = await browser.newContext({ viewport: { width: 400, height: 300 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.setContent(PAGE, { waitUntil: 'load' });
    const screenshot = headless ? null : `screenshots/scrollbar-${label}.png`;
    if (screenshot) await page.screenshot({ path: resolve(out, screenshot) });
    const reading = await page.evaluate(`(() => {
      const box = document.getElementById('box');
      return {
        scrollbarCssWidth: getComputedStyle(box, '::-webkit-scrollbar').width,
        rootGutterWithForcedScroll: window.innerWidth - document.documentElement.clientWidth,
        divGutter: box.offsetWidth - box.clientWidth,
        scrollbarGutterSupported: CSS.supports('scrollbar-gutter', 'stable')
      };
    })()`) as Omit<ScrollbarReading, 'label' | 'headless' | 'screenshot'>;
    await context.close();
    return { label, headless, ...reading, screenshot };
  } finally { await browser.close(); }
}

export async function scrollbars(options: { out: string; headlessOnly?: boolean }): Promise<Record<string, unknown>> {
  const executable = await chromeExecutable();
  await mkdir(resolve(options.out, 'screenshots'), { recursive: true });
  const readings: ScrollbarReading[] = [];
  const modes: { label: string; flags: string[] }[] = [
    { label: 'no-flag', flags: [] },
    { label: 'classic-flag', flags: ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar'] },
    { label: 'overlay-flag', flags: ['--enable-features=OverlayScrollbar,FluentOverlayScrollbar'] }
  ];
  for (const mode of modes) readings.push(await read(mode.label, true, mode.flags, executable, options.out));
  if (!options.headlessOnly) for (const mode of modes) readings.push(await read(mode.label, false, mode.flags, executable, options.out));
  const result = { capturedAt: new Date().toISOString(), host: { hostOs: platform(), osRelease: release(), architecture: arch() }, readings };
  await writeFile(resolve(options.out, 'scrollbars.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result.readings.map(reading => ({ label: reading.label, headless: reading.headless, css: reading.scrollbarCssWidth, root: reading.rootGutterWithForcedScroll, div: reading.divGutter }))));
  return result;
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && import.meta.url === new URL('file://' + resolve(process.argv[1])).href) {
  const out = argument('--out') ?? resolve(HERE, 'evidence', 'scrollbars');
  scrollbars({ out, headlessOnly: process.argv.includes('--headless-only') })
    .catch(error => { console.error(String(error)); process.exitCode = 1; });
}
