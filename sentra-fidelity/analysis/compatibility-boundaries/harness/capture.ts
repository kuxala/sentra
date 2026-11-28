import { mkdir, readFile, readdir, writeFile, access } from 'node:fs/promises';
import { arch, hostname, platform, release, type } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { startProbeServer } from './server.js';
import type { CaptureResult, HarnessProfile, IdentityHintValue, Mode, ReferenceRun } from './types.js';

const HERE = resolve(import.meta.dirname, '..');
const FIDELITY_ROOT = resolve(HERE, '..', '..');
const PROBES = resolve(HERE, 'probes');

export const CHORDS: { chord: string; note: string }[] = [
  { chord: 'Control+a', note: 'windows/linux select-all' },
  { chord: 'Meta+a', note: 'macos select-all' },
  { chord: 'Control+ArrowLeft', note: 'word-left on windows/linux' },
  { chord: 'Meta+ArrowLeft', note: 'line-left on macos' },
  { chord: 'Alt+ArrowLeft', note: 'word-left on macos' },
  { chord: 'Control+ArrowRight', note: 'word-right on windows/linux' },
  { chord: 'Meta+ArrowRight', note: 'line-right on macos' },
  { chord: 'Control+Backspace', note: 'delete word left' },
  { chord: 'Alt+Backspace', note: 'undo/word delete on macos' },
  { chord: 'Shift+Home', note: 'select to line start' },
  { chord: 'Control+c', note: 'copy, Windows/Linux' },
  { chord: 'Meta+c', note: 'copy, macOS' },
  { chord: 'Control+v', note: 'paste, Windows/Linux' },
  { chord: 'Meta+v', note: 'paste, macOS' }
];

export async function chromeExecutable(): Promise<string> {
  const candidates = process.env.CHROME_PATH
    ? [process.env.CHROME_PATH]
    : platform() === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : platform() === 'win32'
        ? [join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'Google/Chrome/Application/chrome.exe')]
        : ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/opt/google/chrome/chrome'];
  for (const candidate of candidates) {
    try { await access(candidate); return candidate; } catch { /* try next stock Chrome */ }
  }
  throw new Error('Stock Google Chrome not found; set CHROME_PATH.');
}

export async function readProfile(mode: Exclude<Mode, 'stock'>): Promise<HarnessProfile> {
  const value: unknown = JSON.parse(await readFile(resolve(FIDELITY_ROOT, 'profiles', mode + '.json'), 'utf8'));
  return value as HarnessProfile;
}

function launchFlags(profile: HarnessProfile | null): string[] {
  const flags: string[] = [];
  if (profile?.scrollbarStyle === 'overlay') flags.push('--enable-features=OverlayScrollbar,FluentOverlayScrollbar');
  if (profile?.scrollbarStyle === 'classic') flags.push('--disable-features=OverlayScrollbar,FluentOverlayScrollbar');
  return flags;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function hintBrands(value: unknown): { brand: string; version: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    const item = asObject(entry);
    return item && typeof item.brand === 'string' && typeof item.version === 'string' ? [{ brand: item.brand, version: item.version }] : [];
  });
}

/** Reimplements the exact CDP application of src/run.ts (lines 67-80). */
export async function applyProfile(options: { page: Page; context: BrowserContext; profile: HarnessProfile; reference: ReferenceRun | null; chromeVersion: string; chromeMajor: number; applied: string[] }): Promise<void> {
  const { page, context, profile, reference, chromeVersion, chromeMajor, applied } = options;
  await page.emulateMedia(profile.media);
  const cdp = await context.newCDPSession(page);
  const referenceValue = (probe: string): Record<string, unknown> | null =>
    asObject(reference?.observations.find(observation => observation.probe === probe)?.value ?? null);
  const refIdentity = referenceValue('identity-user-agent');
  const refHints = referenceValue('identity-client-hints');
  const refPlatform = referenceValue('identity-platform');
  const userAgent = profile.useReferenceIdentity && refIdentity && typeof refIdentity.userAgent === 'string'
    ? refIdentity.userAgent
    : profile.userAgent?.replaceAll('{{chromeVersion}}', chromeVersion);
  const platformValue = profile.useReferenceIdentity && refPlatform && typeof refPlatform.platform === 'string'
    ? refPlatform.platform
    : profile.platform;
  const hints = profile.useReferenceIdentity ? refHints : null;
  let metadata: IdentityHintValue | undefined;
  if (hints) {
    metadata = {
      platform: String(hints.platform),
      platformVersion: String(hints.platformVersion),
      architecture: String(hints.architecture),
      bitness: String(hints.bitness),
      model: String(hints.model),
      mobile: Boolean(hints.mobile),
      wow64: Boolean(hints.wow64),
      brands: hintBrands(hints.brands),
      fullVersionList: hintBrands(hints.fullVersionList),
      ...(Array.isArray(hints.formFactors) ? { formFactors: hints.formFactors.filter((value): value is string => typeof value === 'string') } : {})
    };
  } else if (profile.clientHints) {
    metadata = {
      ...profile.clientHints,
      wow64: false,
      brands: [{ brand: 'Google Chrome', version: String(chromeMajor) }, { brand: 'Chromium', version: String(chromeMajor) }],
      fullVersionList: [{ brand: 'Google Chrome', version: chromeVersion }, { brand: 'Chromium', version: chromeVersion }]
    };
  }
  if (userAgent && userAgent !== 'reference') {
    await cdp.send('Emulation.setUserAgentOverride', { userAgent, platform: platformValue === 'reference' ? undefined : platformValue, userAgentMetadata: metadata });
    applied.push('Emulation.setUserAgentOverride');
  }
  if (Object.keys(profile.fonts).length) {
    await cdp.send('Page.setFontFamilies', { fontFamilies: profile.fonts });
    applied.push('Page.setFontFamilies');
  }
}

async function driveKeyboard(page: Page): Promise<Record<string, unknown>> {
  const results: Record<string, unknown> = {};
  for (const { chord, note } of CHORDS) {
    await page.evaluate(() => (window as unknown as { __reset: () => unknown }).__reset());
    try {
      await page.keyboard.press(chord);
    } catch (error) {
      results[chord] = { chord, note, error: String(error) };
      continue;
    }
    const value = await page.evaluate(() => (window as unknown as { __read: () => unknown }).__read());
    results[chord] = { chord, note, ...(value as Record<string, unknown>) };
  }
  return results;
}

export interface CaptureOptions {
  mode: Mode;
  out: string;
  reference?: string;
  headed?: boolean;
}

export async function capture(options: CaptureOptions): Promise<CaptureResult> {
  const profile = options.mode === 'stock' ? null : await readProfile(options.mode);
  const reference = options.reference ? JSON.parse(await readFile(resolve(options.reference, 'run.json'), 'utf8')) as ReferenceRun : null;
  const executable = await chromeExecutable();
  const flags = launchFlags(profile);
  const applied: string[] = [];
  const browser: Browser = await chromium.launch({ executablePath: executable, headless: !options.headed, args: flags });
  const server = await startProbeServer(PROBES);
  const results: Record<string, unknown> = {};
  const screenshots: Record<string, string> = {};
  const errors: Record<string, string> = {};
  try {
    const chromeVersion = browser.version();
    const chromeMajor = Number(chromeVersion.split('.')[0]);
    const viewport = profile?.viewport ?? { width: 1280, height: 900 };
    const context = await browser.newContext({ viewport, deviceScaleFactor: profile?.deviceScaleFactor ?? 1, hasTouch: profile?.touch ?? false });
    const names = (await readdir(PROBES)).filter(name => name.endsWith('.html') && name !== 'surface-child.html').sort();
    await mkdir(options.out, { recursive: true });
    await mkdir(resolve(options.out, 'screenshots'), { recursive: true });
    for (const filename of names) {
      const name = filename.replace(/\.html$/, '');
      const page = await context.newPage();
      try {
        if (profile) await applyProfile({ page, context, profile, reference, chromeVersion, chromeMajor, applied });
        const query = name === 'surfaces' ? `?alt=${encodeURIComponent(server.origins.localhost)}` : '';
        await page.goto(server.origins.loopback + '/' + filename + query, { waitUntil: 'load' });
        await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });
        let value: unknown;
        if (name === 'keyboard') {
          value = { chords: await driveKeyboard(page) };
        } else {
          value = await page.evaluate(async () => {
            const probe = (window as unknown as { __probe?: () => Promise<unknown> }).__probe;
            return probe ? await probe() : null;
          });
        }
        const screenshot = `screenshots/${name}.png`;
        await page.screenshot({ path: resolve(options.out, screenshot), animations: 'disabled', caret: 'hide', scale: 'device' });
        results[name] = value;
        screenshots[name] = screenshot;
        if (name === 'surfaces') {
          // Does a page-level override survive navigation to another document?
          await page.goto(server.origins.loopback + '/surface-child.html?token=after-navigation', { waitUntil: 'load' });
          results['surfaces-after-navigation'] = await page.evaluate(async () => {
            const probe = (window as unknown as { __probe?: () => Promise<unknown> }).__probe;
            return probe ? await probe() : null;
          });
          const popupPromise = context.waitForEvent('page', { timeout: 5000 }).catch(() => null);
          await page.goto(server.origins.loopback + '/surfaces.html?alt=' + encodeURIComponent(server.origins.localhost), { waitUntil: 'load' });
          await page.locator('#open').click();
          const popup = await popupPromise;
          if (popup) {
            await popup.waitForLoadState('load').catch(() => undefined);
            results['surfaces-popup'] = await popup.evaluate(async () => {
              const probe = (window as unknown as { __probe?: () => Promise<unknown> }).__probe;
              return probe ? await probe() : null;
            });
            await popup.close();
          } else {
            results['surfaces-popup'] = { blocked: true };
          }
        }
      } catch (error) {
        errors[name] = String(error);
      } finally {
        await page.close();
      }
    }
    const result: CaptureResult = {
      mode: options.mode,
      profile,
      capturedAt: new Date().toISOString(),
      environment: {
        hostOs: platform(), osRelease: release(), architecture: arch(), chromeVersion, executable,
        headless: !options.headed, flags: [...flags, `os:${type()}`, `hostname:${hostname()}`]
      },
      reference: options.reference ? resolve(options.reference) : null,
      applied,
      results,
      screenshots,
      errors
    };
    await writeFile(resolve(options.out, 'capture.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ out: resolve(options.out), mode: options.mode, chromeVersion, probes: Object.keys(results).length, errors }));
    return result;
  } finally {
    await browser.close();
    await server.close();
  }
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && import.meta.url === new URL('file://' + resolve(process.argv[1])).href) {
  const mode = (argument('--mode') ?? 'stock') as Mode;
  const out = argument('--out');
  if (!out) throw new Error('Usage: tsx capture.ts --mode stock|windows|macos --out DIR [--reference RUN_DIR] [--headed]');
  capture({ mode, out: resolve(out), reference: argument('--reference'), headed: process.argv.includes('--headed') })
    .catch(error => { console.error(String(error)); process.exitCode = 1; });
}
