import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { arch, platform, release } from 'node:os';
import { chromium } from 'playwright';
import type { Browser, BrowserContext } from 'playwright';
import { startProbeServer } from './server.js';
import { applyProfile, chromeExecutable, readProfile } from './capture.js';
import type { HarnessProfile, ReferenceRun } from './types.js';

const HERE = resolve(import.meta.dirname, '..');
const PROBES = resolve(HERE, 'probes');
const REFERENCES = resolve(HERE, '..', '..', 'reference-baselines');

export interface Snapshot {
  userAgent: string;
  platform: string;
  uaDataPlatform: string | null;
  uaDataPlatformVersion: string | null;
  fullVersion: string | null;
  architectures: string | null;
  scrollbarCssWidth: string;
  scrollbarGutter: number;
  rootGutter: number;
  arialWidth: number;
  systemWidth: number;
  segoeWidth: number;
  colorSchemeDark: boolean;
  reducedMotion: boolean;
  maxTouchPoints: number;
  devicePixelRatio: number;
  screenWidth: number;
}

async function snapshot(context: BrowserContext, origin: string, options: { profile?: HarnessProfile | null; reference?: ReferenceRun | null; chromeVersion?: string }): Promise<Snapshot> {
  const page = await context.newPage();
  try {
    if (options.profile) {
      await applyProfile({
        page, context, profile: options.profile, reference: options.reference ?? null,
        chromeVersion: options.chromeVersion ?? '0.0.0.0', chromeMajor: Number((options.chromeVersion ?? '0').split('.')[0]), applied: []
      });
    }
    await page.goto(origin + '/controls.html', { waitUntil: 'load' });
    // A string expression avoids tsx/esbuild's __name helper leaking into the page context.
    const expression = `(async () => {
      const data = navigator.userAgentData;
      const high = data ? await data.getHighEntropyValues(['architecture','bitness','fullVersionList','platformVersion']) : null;
      const scroller = document.getElementById('scroller');
      const measure = function (family) {
        const span = document.createElement('span');
        span.style.cssText = 'position:absolute;white-space:pre;font:32px ' + family;
        span.textContent = 'Hamburgefontsiv 0123456789 WWW iii';
        document.body.append(span);
        const width = span.getBoundingClientRect().width;
        span.remove();
        return width;
      };
      return {
        userAgent: navigator.userAgent,
        platform: navigator.platform,
        uaDataPlatform: data ? data.platform : null,
        uaDataPlatformVersion: high ? high.platformVersion : null,
        fullVersion: (high && high.fullVersionList && high.fullVersionList[0]) ? high.fullVersionList[0].version : null,
        architectures: high ? high.architecture + '/' + high.bitness : null,
        scrollbarCssWidth: getComputedStyle(scroller, '::-webkit-scrollbar').width,
        scrollbarGutter: scroller.offsetWidth - scroller.clientWidth,
        rootGutter: window.innerWidth - document.documentElement.clientWidth,
        arialWidth: measure('Arial'),
        systemWidth: measure('system-ui'),
        segoeWidth: measure("'Segoe UI'"),
        colorSchemeDark: matchMedia('(prefers-color-scheme: dark)').matches,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        maxTouchPoints: navigator.maxTouchPoints,
        devicePixelRatio: window.devicePixelRatio,
        screenWidth: screen.width
      };
    })()`;
    return await page.evaluate(expression) as unknown as Snapshot;
  } finally {
    await page.close();
  }
}

async function loadReference(target: 'windows' | 'macos'): Promise<ReferenceRun | null> {
  const directory = resolve(REFERENCES, target);
  const names = (await readFile(resolve(directory, '158.0.8127.89', 'run.json'), 'utf8').catch(() => null));
  return names ? JSON.parse(names) as ReferenceRun : null;
}

export interface IsolationResult {
  capturedAt: string;
  host: { hostOs: string; osRelease: string; architecture: string; chromeVersion: string };
  contexts: Record<string, Snapshot[]>;
  flags: Record<string, Snapshot>;
  notes: string[];
}

export async function isolation(options: { out: string; headed?: boolean }): Promise<IsolationResult> {
  const executable = await chromeExecutable();
  const server = await startProbeServer(PROBES);
  const result: IsolationResult = { capturedAt: new Date().toISOString(), host: { hostOs: platform(), osRelease: release(), architecture: arch(), chromeVersion: '' }, contexts: {}, flags: {}, notes: [] };
  try {
    const windowsProfile = await readProfile('windows');
    const macosProfile = await readProfile('macos');
    const windowsReference = await loadReference('windows');
    const macosReference = await loadReference('macos');

    // A. Stock and profiled contexts in the same browser process, interleaved.
    const browser: Browser = await chromium.launch({ executablePath: executable, headless: !options.headed });
    result.host.chromeVersion = browser.version();
    try {
      const stock = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
      const profiled = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
      const interleaved: Snapshot[] = [];
      for (let round = 1; round <= 3; round++) {
        interleaved.push(await snapshot(stock, server.origins.loopback, {}));
        interleaved.push(await snapshot(profiled, server.origins.loopback, { profile: windowsProfile, reference: windowsReference, chromeVersion: browser.version() }));
      }
      result.contexts['stock-and-windows-interleaved'] = interleaved;
      // A page created in a profiled context but never given the page-level override: this is the new-tab/popup topology.
      const unapplied = await profiled.newPage();
      await unapplied.goto(server.origins.loopback + '/controls.html', { waitUntil: 'load' });
      const unappliedSnapshot = await unapplied.evaluate("(() => ({ userAgent: navigator.userAgent, platform: navigator.platform, uaDataPlatform: navigator.userAgentData ? navigator.userAgentData.platform : null }))()") as { userAgent: string; platform: string; uaDataPlatform: string | null };
      result.contexts['profiled-context-unapplied-page'] = [{ ...interleaved[0]!, ...unappliedSnapshot }];
      await unapplied.close();
      await stock.close();
      await profiled.close();

      // B. Two different profiles in the same browser process.
      const windowsContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
      const macosContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
      const crossed: Snapshot[] = [];
      for (let round = 1; round <= 3; round++) {
        crossed.push(await snapshot(windowsContext, server.origins.loopback, { profile: windowsProfile, reference: windowsReference, chromeVersion: browser.version() }));
        crossed.push(await snapshot(macosContext, server.origins.loopback, { profile: macosProfile, reference: macosReference, chromeVersion: browser.version() }));
      }
      result.contexts['windows-and-macos-interleaved'] = crossed;
      await windowsContext.close();
      await macosContext.close();
    } finally { await browser.close(); }

    // C. Launch-flag observability: does the scrollbar feature flag change anything measurable?
    for (const [label, flags] of [
      ['no-flag', [] as string[]],
      ['classic-flag', ['--disable-features=OverlayScrollbar,FluentOverlayScrollbar']],
      ['overlay-flag', ['--enable-features=OverlayScrollbar,FluentOverlayScrollbar']]
    ] as const) {
      const browserWithFlag = await chromium.launch({ executablePath: executable, headless: !options.headed, args: [...flags] });
      try {
        const context = await browserWithFlag.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
        result.flags[label] = await snapshot(context, server.origins.loopback, {});
        await context.close();
      } finally { await browserWithFlag.close(); }
    }
    result.notes.push('Each snapshot is one page load; scrollbarCssWidth is getComputedStyle(scroller,"::-webkit-scrollbar").width.');
    result.notes.push('Profiled contexts receive the profile per page with the same CDP calls as src/run.ts; the unapplied page receives none.');
    await mkdir(options.out, { recursive: true });
    await writeFile(resolve(options.out, 'isolation.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ out: resolve(options.out), contexts: Object.keys(result.contexts), flags: Object.keys(result.flags) }));
    return result;
  } finally { await server.close(); }
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && import.meta.url === new URL('file://' + resolve(process.argv[1])).href) {
  const out = argument('--out');
  if (!out) throw new Error('Usage: tsx isolation.ts --out DIR [--headed]');
  isolation({ out: resolve(out), headed: process.argv.includes('--headed') })
    .catch(error => { console.error(String(error)); process.exitCode = 1; });
}
