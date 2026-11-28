import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Json, Observation, Run } from '../../../src/types.js';

const HERE = resolve(import.meta.dirname, '..');
const FIDELITY_ROOT = resolve(HERE, '..', '..');
const EVIDENCE = resolve(HERE, 'evidence');

type Direction = 'improves' | 'unchanged' | 'worsens' | 'not-applicable';

interface Row {
  target: 'windows' | 'macos';
  category: string;
  probe: string;
  field: string;
  genuine: Json;
  stockHost: Json;
  profiledHost: Json;
  stockPass: boolean;
  profilePass: boolean;
  verdict: Direction;
}

async function loadRun(path: string): Promise<Run> {
  return JSON.parse(await readFile(resolve(path, 'run.json'), 'utf8')) as Run;
}

function flatten(value: Json, prefix = ''): Map<string, Json> {
  const map = new Map<string, Json>();
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) map.set(prefix, value);
    for (const [key, child] of entries) for (const [path, item] of flatten(child as Json, prefix ? prefix + '.' + key : key)) map.set(path, item);
  } else map.set(prefix, value);
  return map;
}

function observation(run: Run, probe: string): Observation {
  const found = run.observations.find(entry => entry.probe === probe);
  if (!found) throw new Error('missing probe ' + probe + ' in ' + run.id);
  return found;
}

function numericEqual(a: Json, b: Json, tolerance: number): boolean {
  return typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= tolerance : JSON.stringify(a) === JSON.stringify(b);
}

export const BOX_TOLERANCE_PX = 1;
export const TEXT_TOLERANCE_PX = 1;

function compareProbe(options: { target: 'windows' | 'macos'; genuine: Run; stock: Run; profiled: Run; probe: string; category: string; fields?: string[] }): Row[] {
  const { target, genuine, stock, profiled, probe, category, fields } = options;
  const expected = observation(genuine, probe);
  const stockValue = observation(stock, probe);
  const profileValue = observation(profiled, probe);
  const expectedFields = flatten(expected.value as Json);
  const stockFields = flatten(stockValue.value as Json);
  const profileFields = flatten(profileValue.value as Json);
  const selected = fields ?? [...expectedFields.keys()];
  const rows: Row[] = [];
  for (const field of selected) {
    if (field === 'text' || field === 'font' || field.endsWith('.font')) continue;
    const genuineValue = expectedFields.get(field) ?? null;
    const stockHost = stockFields.get(field) ?? null;
    const profiledHost = profileFields.get(field) ?? null;
    const tolerance = category === 'text' ? TEXT_TOLERANCE_PX : 0;
    const stockPass = numericEqual(genuineValue, stockHost, tolerance);
    const profilePass = numericEqual(genuineValue, profiledHost, tolerance);
    const verdict: Direction = stockPass && profilePass ? 'unchanged' : !stockPass && profilePass ? 'improves' : stockPass && !profilePass ? 'worsens' : 'unchanged';
    rows.push({ target, category, probe, field, genuine: genuineValue, stockHost, profiledHost, stockPass, profilePass, verdict });
  }
  return rows;
}

function compareBoxes(options: { target: 'windows' | 'macos'; genuine: Run; stock: Run; profiled: Run; probe: string }): Row[] {
  const { target, genuine, stock, profiled, probe } = options;
  const base = observation(genuine, probe).boxes.filter(box => box.box.width * box.box.height > 0);
  const rows: Row[] = [];
  for (const box of base) {
    const stockBox = observation(stock, probe).boxes.find(entry => entry.key === box.key);
    const profileBox = observation(profiled, probe).boxes.find(entry => entry.key === box.key);
    const tolerance = BOX_TOLERANCE_PX;
    const stockPass = Boolean(stockBox) && (['x', 'y', 'width', 'height'] as const).every(key => numericEqual(box.box[key], stockBox!.box[key], tolerance));
    const profilePass = Boolean(profileBox) && (['x', 'y', 'width', 'height'] as const).every(key => numericEqual(box.box[key], profileBox!.box[key], tolerance));
    const verdict: Direction = stockPass && profilePass ? 'unchanged' : !stockPass && profilePass ? 'improves' : stockPass && !profilePass ? 'worsens' : 'unchanged';
    rows.push({ target, category: 'layout', probe, field: 'box.' + box.key, genuine: box.box as unknown as Json, stockHost: stockBox?.box as unknown as Json ?? null, profiledHost: profileBox?.box as unknown as Json ?? null, stockPass, profilePass, verdict });
  }
  return rows;
}

const PROBES = [
  ['identity', 'identity-user-agent', ['userAgent']],
  ['identity', 'identity-platform', ['platform']],
  ['identity', 'identity-client-hints', ['platform', 'platformVersion', 'architecture', 'bitness', 'brands.2.version', 'fullVersionList.2.version']],
  ['identity', 'identity-touch', ['maxTouchPoints', 'ontouchstart']],
  ['input', 'input-select-all-control', ['start', 'end', 'selected']],
  ['input', 'input-select-all-meta', ['start', 'end', 'selected']],
  ['input', 'input-profile-modifier', ['start', 'end', 'selected']],
  ['input', 'input-copy-control', ['pasted', 'events.0', 'events.1']],
  ['input', 'input-copy-meta', ['pasted', 'events.0', 'events.1']],
  ['input', 'input-media-pointer', ['(hover: hover)', '(pointer: fine)', '(any-pointer: coarse)']],
  ['input', 'input-media-preferences', ['(prefers-color-scheme: light)', '(prefers-color-scheme: dark)', '(forced-colors: active)']],
  ['text', 'text-arial', ['width', 'height']],
  ['text', 'text-helvetica', ['width', 'height']],
  ['text', 'text-monospace', ['width', 'height']],
  ['text', 'text-segoe-ui', ['width', 'height']],
  ['text', 'text-system-ui', ['width', 'height']],
  ['text', 'text-emoji', ['width', 'height']],
  ['layout', 'layout-button', ['width']],
  ['layout', 'layout-select', ['width']],
  ['layout', 'layout-date', ['width']],
  ['layout', 'layout-text-input', ['width']],
  ['layout', 'layout-checkbox', ['width']],
  ['layout', 'layout-range', ['width']],
  ['layout', 'layout-scrollbar', ['scrollbar']],
  ['layout', 'layout-root-scrollbar', ['gutter']]
] as const;

export interface ComparisonTable {
  target: 'windows' | 'macos';
  genuine: { id: string; hostOs: string; osRelease: string; architecture: string; chromeVersion: string };
  stock: { id: string; osRelease: string; chromeVersion: string };
  profiled: { id: string; osRelease: string; chromeVersion: string; profile: string | null };
  counts: { improves: number; worsens: number; unchanged: number };
  rows: Row[];
}

async function build(target: 'windows' | 'macos'): Promise<ComparisonTable> {
  const genuine = await loadRun(resolve(FIDELITY_ROOT, 'reference-baselines', target, '158.0.8127.89'));
  const stock = await loadRun(resolve(EVIDENCE, 'official-suite28', 'stock-macos'));
  const profiledPath = target === 'windows' ? 'windows-profile-macos' : 'macos-profile-macos';
  const profiled = await loadRun(resolve(EVIDENCE, 'official-suite28', profiledPath));
  const rows: Row[] = [];
  for (const [category, probe, fields] of PROBES) rows.push(...compareProbe({ target, genuine, stock, profiled, probe, category: category as string, fields: [...fields] }));
  for (const probe of ['layout-date', 'layout-select', 'layout-text-input', 'layout-button', 'layout-checkbox', 'layout-range']) rows.push(...compareBoxes({ target, genuine, stock, profiled, probe }));
  const counts = { improves: rows.filter(row => row.verdict === 'improves').length, worsens: rows.filter(row => row.verdict === 'worsens').length, unchanged: rows.filter(row => row.verdict === 'unchanged').length };
  return {
    target,
    genuine: { id: genuine.id, hostOs: genuine.hostOs, osRelease: genuine.osRelease, architecture: genuine.architecture, chromeVersion: genuine.chromeVersion },
    stock: { id: stock.id, osRelease: stock.osRelease, chromeVersion: stock.chromeVersion },
    profiled: { id: profiled.id, osRelease: profiled.osRelease, chromeVersion: profiled.chromeVersion, profile: profiled.profile?.name ?? null },
    counts, rows
  };
}

export async function compare(): Promise<{ windows: ComparisonTable; macos: ComparisonTable }> {
  const windows = await build('windows');
  const macos = await build('macos');
  await mkdir(resolve(EVIDENCE, 'tables'), { recursive: true });
  await writeFile(resolve(EVIDENCE, 'tables', 'three-way.json'), JSON.stringify({ windows, macos }, null, 2) + '\n');
  console.log(JSON.stringify({ windows: windows.counts, macos: macos.counts }));
  return { windows, macos };
}

if (process.argv[1] && import.meta.url === new URL('file://' + resolve(process.argv[1])).href) {
  compare().catch(error => { console.error(String(error)); process.exitCode = 1; });
}
