import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { release, arch } from 'node:os';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { chromeExecutable } from '../run.js';
import { CAPTURE_CONTRACT, V1_PROBES, V2_PROBES, suiteHash, splitHash, probeNames, loadSplit, root, hostOs } from './common.js';
import type { Category, IdentityCheck, IdentitySurfaces, Json, Observation, Profile, Run, SurfaceIdentity } from './types.js';

interface ReferenceShape { observations: { probe: string; value: unknown }[] }

type SurfaceName = 'document' | 'sameOriginFrame' | 'crossOriginFrame' | 'popup' | 'dedicatedWorker' | 'sharedWorker' | 'serviceWorker';

interface UserAgentMetadata {
  platform: string; platformVersion: string; architecture: string; bitness: string; model: string;
  mobile: boolean; wow64: boolean; brands: { brand: string; version: string }[];
  fullVersionList: { brand: string; version: string }[]; formFactors?: string[];
}

interface FontFamilies { standard?: string; fixed?: string; serif?: string; sansSerif?: string; cursive?: string; fantasy?: string }

const STRIPPED_DEFAULTS = [
  '--hide-scrollbars',
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4'
];

const FONT_FAMILIES = ['sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'Segoe UI', 'Arial', 'Helvetica', 'Times New Roman', 'Courier New', 'Georgia', 'Selawik', 'Carlito', 'Liberation Sans', 'Nimbus Sans'];

export interface RunOptions {
  real?: boolean;
  profileName?: string;
  out?: string;
  baseline?: string;
  headed?: boolean;
  keepAutomationDefaults?: boolean;
  identityFailClosed?: boolean;
  suite?: 'v1' | 'v2';
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

function parseProfile(value: unknown): Profile {
  if (!value || typeof value !== 'object') throw new Error('Invalid profile');
  const profile = value as Partial<Profile>;
  if (typeof profile.name !== 'string' || !['windows', 'macos', 'linux'].includes(profile.targetOs ?? '') || !profile.viewport || !profile.media || !profile.fonts) throw new Error('Profile does not match the required schema');
  return profile as Profile;
}

interface ResolvedIdentity { userAgent: string | undefined; platform: string | undefined; uaDataPlatform: string | null; metadata: UserAgentMetadata | undefined }

function resolveIdentity(options: { profile: Profile; reference: ReferenceShape | null; chromeVersion: string; chromeMajor: number }): ResolvedIdentity {
  const { profile, reference, chromeVersion, chromeMajor } = options;
  const find = (probe: string): Record<string, unknown> | null => {
    const value = reference?.observations.find(observation => observation.probe === probe)?.value;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  };
  const referenceUserAgent = find('identity-user-agent');
  const referencePlatform = find('identity-platform');
  const referenceHints = find('identity-client-hints');
  const userAgent = profile.useReferenceIdentity && referenceUserAgent && typeof referenceUserAgent.userAgent === 'string'
    ? referenceUserAgent.userAgent
    : profile.userAgent?.replaceAll('{{chromeVersion}}', chromeVersion);
  const platform = profile.useReferenceIdentity && referencePlatform && typeof referencePlatform.platform === 'string'
    ? referencePlatform.platform
    : profile.platform;
  let metadata: UserAgentMetadata | undefined;
  let uaDataPlatform: string | null = null;
  const hints = profile.useReferenceIdentity ? referenceHints : null;
  const brands = (value: unknown): { brand: string; version: string }[] => Array.isArray(value)
    ? value.flatMap(entry => {
        const item = entry && typeof entry === 'object' ? entry as Record<string, unknown> : null;
        return item && typeof item.brand === 'string' && typeof item.version === 'string' ? [{ brand: item.brand, version: item.version }] : [];
      })
    : [];
  if (hints) {
    uaDataPlatform = String(hints.platform);
    metadata = {
      platform: String(hints.platform), platformVersion: String(hints.platformVersion), architecture: String(hints.architecture),
      bitness: String(hints.bitness), model: String(hints.model), mobile: Boolean(hints.mobile), wow64: Boolean(hints.wow64),
      brands: brands(hints.brands), fullVersionList: brands(hints.fullVersionList),
      ...(Array.isArray(hints.formFactors) ? { formFactors: hints.formFactors.filter((entry): entry is string => typeof entry === 'string') } : {})
    };
  } else if (profile.clientHints) {
    uaDataPlatform = profile.clientHints.platform;
    metadata = {
      ...profile.clientHints, wow64: false,
      brands: [{ brand: 'Google Chrome', version: String(chromeMajor) }, { brand: 'Chromium', version: String(chromeMajor) }],
      fullVersionList: [{ brand: 'Google Chrome', version: chromeVersion }, { brand: 'Chromium', version: chromeVersion }]
    };
  }
  return { userAgent, platform, uaDataPlatform, metadata };
}

const appliedPages = new WeakSet<Page>();

export async function applyProfile(options: { page: Page; context: BrowserContext; profile: Profile; identity: ResolvedIdentity; applied: string[] }): Promise<void> {
  const { page, context, profile, identity, applied } = options;
  await page.emulateMedia(profile.media);
  if (appliedPages.has(page)) return;
  appliedPages.add(page);
  const cdp = await context.newCDPSession(page);
  if (identity.userAgent) {
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: identity.userAgent, platform: identity.platform, userAgentMetadata: identity.metadata });
    applied.push('Emulation.setUserAgentOverride');
  }
  if (Object.keys(profile.fonts).length) {
    await cdp.send('Page.setFontFamilies', { fontFamilies: profile.fonts as FontFamilies });
    applied.push('Page.setFontFamilies');
  }
}

function startServer(): Promise<{ origin: string; altOrigin: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0] ?? '/';
    if (path.includes('..')) { response.writeHead(400); response.end(); return; }
    const candidates = [resolve(V2_PROBES, '.' + path), resolve(V1_PROBES, '.' + path)];
    void (async () => {
      for (const file of candidates) {
        try {
          const data = await readFile(file);
          response.writeHead(200, {
            'Content-Type': extname(file) === '.js' ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Security-Policy': "default-src 'self' blob:; script-src 'self' 'unsafe-inline' blob:; worker-src 'self' blob:; frame-src http://127.0.0.1:* http://localhost:*; style-src 'self' 'unsafe-inline'; font-src 'self'"
          });
          response.end(data);
          return;
        } catch { /* next directory */ }
      }
      response.writeHead(404); response.end();
    })();
  });
  return new Promise((done, reject) => {
    server.on('error', reject);
    server.listen(0, '0.0.0.0', () => {
      const address = server.address();
      if (!address || typeof address === 'string') { reject(new Error('no port')); return; }
      done({
        origin: `http://127.0.0.1:${address.port}`,
        altOrigin: `http://localhost:${address.port}`,
        close: () => new Promise<void>((resolveClose, rejectClose) => server.close(error => error ? rejectClose(error) : resolveClose()))
      });
    });
  });
}

async function driveInput(options: { page: Page; name: string; modifier: string; touch: boolean }): Promise<void> {
  const { page, name, modifier, touch } = options;
  if (name.startsWith('input-select-all-')) { await page.locator('#editor').focus(); await page.locator('#editor').evaluate((e: HTMLInputElement) => e.setSelectionRange(e.value.length, e.value.length)); await page.keyboard.press(`${name.endsWith('control') ? 'Control' : 'Meta'}+a`); }
  if (name === 'input-copy-control' || name === 'input-copy-meta') {
    await page.evaluate(() => { const w = window as unknown as { events: string[] }; w.events = []; for (const t of ['copy', 'paste']) document.addEventListener(t, () => w.events.push(t)); });
    await page.locator('#source').focus(); await page.locator('#source').evaluate((e: HTMLInputElement) => e.select());
    await page.keyboard.press(`${name.endsWith('control') ? 'Control' : 'Meta'}+c`);
    await page.locator('#destination').focus(); await page.keyboard.press(`${name.endsWith('control') ? 'Control' : 'Meta'}+v`);
  }
  if (name === 'input-profile-modifier') { await page.locator('#editor').focus(); await page.locator('#editor').evaluate((e: HTMLInputElement) => e.setSelectionRange(e.value.length, e.value.length)); await page.keyboard.press(`${modifier}+a`); }
  if (name === 'input-pointer-events') { if (touch) await page.locator('#target').tap(); else await page.locator('#target').click(); }
}

function surface(value: unknown): SurfaceIdentity | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const inner = record.value && typeof record.value === 'object' ? record.value as Record<string, unknown> : record;
  if (typeof inner.userAgent !== 'string' && typeof inner.platform !== 'string') return null;
  return {
    userAgent: typeof inner.userAgent === 'string' ? inner.userAgent : null,
    platform: typeof inner.platform === 'string' ? inner.platform : null,
    uaDataPlatform: typeof inner.uaDataPlatform === 'string' ? inner.uaDataPlatform : null
  };
}

function same(a: SurfaceIdentity | null, expected: SurfaceIdentity): boolean {
  if (!a) return false;
  return a.userAgent === expected.userAgent && a.platform === expected.platform && a.uaDataPlatform === expected.uaDataPlatform;
}

function computeIdentity(options: { surfaces: IdentitySurfaces; mode: 'declared' | 'top-document'; declared: SurfaceIdentity | null; reference: SurfaceIdentity | null }): IdentityCheck {
  const expected = (options.mode === 'declared' ? options.declared : options.surfaces.document) ?? { userAgent: null, platform: null, uaDataPlatform: null };
  const names: SurfaceName[] = ['document', 'sameOriginFrame', 'crossOriginFrame', 'popup', 'dedicatedWorker', 'sharedWorker', 'serviceWorker'];
  const checks = names.map(name => {
    const observed = options.surfaces[name] as SurfaceIdentity | null;
    return { surface: name, pass: same(observed, expected), observed };
  });
  const unsupported = [...options.surfaces.unsupported];
  return {
    mode: options.mode,
    expected,
    surfaces: checks,
    consistent: checks.every(check => check.pass) && unsupported.length === 0,
    unsupported,
    declaredMatchesReference: options.declared && options.reference
      ? same(options.declared, options.reference)
      : null
  };
}

async function collectSurfaces(options: { context: BrowserContext; origin: string; altOrigin: string; profile: Profile | null; identity: ResolvedIdentity | null; applied: string[] }): Promise<IdentitySurfaces> {
  const { context, origin, altOrigin, profile, identity, applied } = options;
  const unsupported: string[] = [];
  const page = await context.newPage();
  try {
    if (profile && identity) await applyProfile({ page, context, profile, identity, applied });
    await page.goto(origin + '/identity-surfaces.html?alt=' + encodeURIComponent(altOrigin), { waitUntil: 'load' });
    const value = await page.evaluate(async () => {
      const probe = (window as unknown as { __probe?: () => Promise<unknown> }).__probe;
      return probe ? await probe() : null;
    }) as Record<string, unknown> | null;
    const popupPromise = context.waitForEvent('page', { timeout: 5000 }).catch(() => null);
    await page.locator('#open').click();
    const popup = await popupPromise;
    let popupValue: unknown = null;
    if (popup) {
      await popup.waitForLoadState('load').catch(() => undefined);
      popupValue = await popup.evaluate(async () => {
        const probe = (window as unknown as { __probe?: () => Promise<unknown> }).__probe;
        return probe ? await probe() : null;
      });
      await popup.close();
    }
    const record = value ?? {};
    const read = (key: string): unknown => (record[key] && typeof record[key] === 'object' ? (record[key] as Record<string, unknown>).value : null);
    const documentSurface = surface(record.document) ?? surface(await page.evaluate("(() => ({ userAgent: navigator.userAgent, platform: navigator.platform, uaDataPlatform: navigator.userAgentData ? navigator.userAgentData.platform : null }))()"));
    const result: IdentitySurfaces = {
      document: documentSurface,
      sameOriginFrame: surface(read('sameOriginFrame')),
      crossOriginFrame: surface(read('crossOriginFrame')),
      popup: surface(popupValue),
      dedicatedWorker: surface(read('dedicatedWorker')),
      sharedWorker: surface(read('sharedWorker')),
      serviceWorker: surface(read('serviceWorker')),
      unsupported
    };
    for (const name of ['sameOriginFrame', 'crossOriginFrame', 'popup', 'dedicatedWorker', 'sharedWorker', 'serviceWorker'] as const) {
      if (!result[name]) unsupported.push(name + ':no-observation');
    }
    return result;
  } finally {
    await page.close();
  }
}

function fontMatches(): Record<string, string> | null {
  if (hostOs() !== 'linux') return null;
  const out: Record<string, string> = {};
  for (const family of FONT_FAMILIES) {
    try {
      out[family] = execFileSync('fc-match', ['-f', '%{family}|%{file}|%{style}', family], { encoding: 'utf8' }).trim();
    } catch (error) {
      out[family] = 'fc-match failed: ' + String(error);
    }
  }
  return out;
}

export async function run(options: RunOptions): Promise<string> {
  if (Boolean(options.real) === Boolean(options.profileName)) throw new Error('Choose exactly one of --real or --profile NAME');
  const suite = options.suite ?? 'v2';
  let profile: Profile | null = null;
  if (options.profileName) {
    if (!/^[a-z0-9-]+$/.test(options.profileName)) throw new Error('Invalid profile name');
    profile = parseProfile(JSON.parse(await readFile(resolve(root, 'profiles', options.profileName + '.json'), 'utf8')) as unknown);
  }
  const executable = await chromeExecutable();
  const flags: string[] = [];
  if (profile?.scrollbarStyle === 'overlay') flags.push('--enable-features=OverlayScrollbar,FluentOverlayScrollbar');
  if (profile?.scrollbarStyle === 'classic') flags.push('--disable-features=OverlayScrollbar,FluentOverlayScrollbar');
  const remove = options.keepAutomationDefaults ? [] : STRIPPED_DEFAULTS;
  const browser: Browser = await chromium.launch({
    executablePath: executable,
    headless: !options.headed,
    args: flags,
    ignoreDefaultArgs: remove
  });
  const server = await startServer();
  let output: string | undefined;
  try {
    const chromeVersion = browser.version();
    const chromeMajor = Number(chromeVersion.split('.')[0]);
    const suiteH = suite === 'v2' ? await suiteHash() : 'v1';
    const splitH = suite === 'v2' ? await splitHash() : 'v1';
    const split = await loadSplit();
    let reference: ReferenceShape | null = null;
    let baselineSource: string | null = null;
    if (profile) {
      baselineSource = options.baseline ? resolve(options.baseline) : resolve(root, 'references-v2', profile.targetOs, 'headless');
      reference = JSON.parse(await readFile(resolve(baselineSource, 'run.json'), 'utf8')) as ReferenceShape;
    }
    const resolved = profile ? resolveIdentity({ profile, reference, chromeVersion, chromeMajor }) : null;
    output = options.out ? resolve(options.out) : resolve(root, 'runs-v2', (profile?.name ?? 'real') + '-' + Date.now());
    await mkdir(resolve(output, '..'), { recursive: true });
    await mkdir(output);
    await mkdir(resolve(output, 'screenshots'));
    const viewport = profile?.viewport ?? { width: 1280, height: 900 };
    const deviceScaleFactor = profile?.deviceScaleFactor ?? 1;
    const context = await browser.newContext({ viewport, deviceScaleFactor, hasTouch: profile?.touch ?? false });
    await context.route('**/*', route => {
      const origin = new URL(route.request().url()).origin;
      return origin === server.origin || origin === server.altOrigin ? route.continue() : route.abort('blockedbyclient');
    });
    const applied: string[] = flags.map(flag => 'launch: ' + flag);
    if (remove.length) applied.push('removed default args: ' + remove.join(' '));
    const limitations: string[] = [];
    if (profile) {
      limitations.push('Platform identity is asserted, not validated by behaviour.');
      limitations.push('Font files are whatever the image installed; missing families fall back.');
    }
    if (!options.headed) limitations.push('Headless capture: scrollbars and native chrome are not painted.');
    const observations: Observation[] = [];
    const names = suite === 'v2' ? await probeNames() : (await readdir(V1_PROBES)).filter(name => name.endsWith('.html')).map(name => name.replace(/\.html$/, '')).sort();
    // Apply the profile to pages the context creates later (popups and target=_blank), not only the first page.
    if (profile && resolved) {
      context.on('page', page => {
        void applyProfile({ page, context, profile: profile!, identity: resolved, applied }).catch(() => undefined);
      });
    }
    for (const name of names) {
      const page = await context.newPage();
      try {
        if (profile && resolved) await applyProfile({ page, context, profile, identity: resolved, applied });
        const query = name === 'identity-surfaces' ? '?alt=' + encodeURIComponent(server.altOrigin) : '';
        const file = name + '.html';
        await page.goto(server.origin + '/' + file + query, { waitUntil: 'load' });
        await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
        await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))); });
        if (profile) await driveInput({ page, name, modifier: profile.modifierKey, touch: profile.touch });
        await page.locator('body').evaluate(e => { e.style.cursor = 'none'; });
        const category = await page.locator('meta[name="category"]').getAttribute('content') as Category;
        const value = await page.evaluate(async () => { const w = window as unknown as { __probe: () => Promise<Json> }; return await w.__probe(); });
        const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('*')).map((e, index) => {
          const b = e.getBoundingClientRect(), style = getComputedStyle(e);
          let textGeometry = null;
          if (b.width > 0 && b.height > 0 && e instanceof HTMLElement) {
            const text = e instanceof HTMLInputElement ? (['text', 'search', 'url', 'tel', 'email', 'number'].includes(e.type) ? e.value : '') : e instanceof HTMLSelectElement ? e.selectedOptions[0]?.textContent ?? '' : e.innerText;
            if (text?.trim()) {
              const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
              if (ctx) { ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`; const m = ctx.measureText(text); textGeometry = { text, width: m.width, height: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent, font: ctx.font }; }
            }
          }
          return { key: e.id ? '#' + e.id : `${index}:${e.tagName.toLowerCase()}`, tag: e.tagName.toLowerCase(), box: { x: b.x, y: b.y, width: b.width, height: b.height }, textGeometry };
        }));
        const screenshot = `screenshots/${name}.png`;
        await page.screenshot({ path: resolve(output, screenshot), animations: 'disabled', caret: 'hide', scale: 'device', fullPage: name === 'identity-surfaces' });
        observations.push({ probe: name, category, value, boxes, screenshot });
      } catch (error) {
        observations.push({ probe: name, category: 'layout', value: null, boxes: [], screenshot: '', error: String(error) });
      } finally {
        await page.close();
      }
    }
    // Identity surface collection and consistency check (E8).
    const surfaces = await collectSurfaces({ context, origin: server.origin, altOrigin: server.altOrigin, profile, identity: resolved, applied });
    const declared: SurfaceIdentity | null = resolved ? { userAgent: resolved.userAgent ?? null, platform: resolved.platform ?? null, uaDataPlatform: resolved.uaDataPlatform } : null;
    const referenceIdentity = reference && {
      userAgent: (reference.observations.find(o => o.probe === 'identity-user-agent')?.value as { userAgent?: string } | undefined)?.userAgent ?? null,
      platform: (reference.observations.find(o => o.probe === 'identity-platform')?.value as { platform?: string } | undefined)?.platform ?? null,
      uaDataPlatform: (reference.observations.find(o => o.probe === 'identity-client-hints')?.value as { platform?: string } | undefined)?.platform ?? null
    };
    const identityCheck: IdentityCheck = computeIdentity({ surfaces, mode: declared ? 'declared' : 'top-document', declared, reference: referenceIdentity });
    await writeFile(resolve(output, 'identity-surfaces.json'), JSON.stringify({ surfaces, check: identityCheck }, null, 2) + '\n');
    if (profile && options.identityFailClosed && !identityCheck.consistent) {
      limitations.push('IDENTITY PREFLIGHT FAILED: ' + [...identityCheck.surfaces.filter(s => !s.pass).map(s => s.surface as string), ...identityCheck.unsupported].join(', '));
    }
    const result: Run = {
      schema: 2, captureContract: CAPTURE_CONTRACT, id: output.split('/').pop() ?? 'run', capturedAt: new Date().toISOString(),
      mode: profile ? 'profile' : 'real', hostOs: hostOs(), osRelease: release(), architecture: arch(),
      chromeVersion, chromeMajor, executable, headed: Boolean(options.headed), viewport, deviceScaleFactor,
      suiteHash: suiteH, splitHash: splitH, profile, baselineSource, flags: { passed: flags, defaultArgsRemoved: remove, headed: Boolean(options.headed) },
      fontMatches: fontMatches(), applied, limitations, identity: identityCheck, observations
    };
    await writeFile(resolve(output, 'run.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ output, chromeVersion, hostOs: hostOs(), headed: result.headed, probes: observations.length, errors: observations.filter(o => o.error).length, identityConsistent: identityCheck?.consistent ?? null, split: split.tuning.length + '/' + split.heldOut.length }));
    if (observations.some(o => o.error)) throw new Error('Probe failures saved in ' + output);
    if (options.identityFailClosed && identityCheck && !identityCheck.consistent) process.exitCode = 3;
    return output;
  } finally {
    await browser.close();
    await server.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run({
    real: process.argv.includes('--real'),
    profileName: argument('--profile'),
    out: argument('--out'),
    baseline: argument('--baseline'),
    headed: process.argv.includes('--headed'),
    keepAutomationDefaults: process.argv.includes('--keep-automation-defaults'),
    identityFailClosed: process.argv.includes('--identity-fail-closed'),
    suite: (argument('--suite') as 'v1' | 'v2' | undefined) ?? 'v2'
  }).catch(error => { console.error(String(error)); process.exitCode = 1; });
}
