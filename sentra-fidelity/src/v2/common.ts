import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platform } from 'node:os';
import type { Json, Os, Run } from './types.js';

export const CAPTURE_CONTRACT = 'fidelity-v4-font-capture-experiments';
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const V1_PROBES = resolve(root, 'probes');
export const V2_PROBES = resolve(root, 'suite-v2', 'probes');
export const V2_ROOT = resolve(root, 'suite-v2');

export function hostOs(): Os {
  const os = platform();
  if (os === 'darwin') return 'macos';
  if (os === 'win32') return 'windows';
  if (os === 'linux') return 'linux';
  throw new Error(`Unsupported host ${os}`);
}

/** Hash of every served file in the v2 suite: both probe directories plus the v2 split. */
export async function suiteHash(): Promise<string> {
  const hash = createHash('sha256');
  for (const directory of [V1_PROBES, V2_PROBES]) {
    for (const name of (await readdir(directory)).sort()) {
      hash.update(directory === V1_PROBES ? 'v1/' : 'v2/');
      hash.update(name);
      hash.update((await readFile(resolve(directory, name), 'utf8')).replaceAll('\r\n', '\n'));
    }
  }
  hash.update('split');
  hash.update((await readFile(resolve(V2_ROOT, 'split.json'), 'utf8')).replaceAll('\r\n', '\n'));
  return hash.digest('hex');
}

export interface Split { tuning: string[]; heldOut: string[] }

export async function loadSplit(): Promise<Split> {
  const split = JSON.parse(await readFile(resolve(V2_ROOT, 'split.json'), 'utf8')) as Split;
  const probes = await probeNames();
  const listed = [...split.tuning, ...split.heldOut];
  if (new Set(listed).size !== listed.length) throw new Error('Split lists a probe twice');
  const missing = probes.filter(name => !listed.includes(name));
  const extra = listed.filter(name => !probes.includes(name));
  if (missing.length || extra.length) throw new Error(`Split does not cover suite: missing ${missing.join(',')} extra ${extra.join(',')}`);
  return split;
}

/** Frozen split checksum: depends on the split content and on the suite it covers. */
export async function splitHash(): Promise<string> {
  const hash = createHash('sha256');
  hash.update(await suiteHash());
  hash.update(JSON.stringify(await loadSplit()));
  return hash.digest('hex');
}

export async function probeNames(): Promise<string[]> {
  const names: string[] = [];
  for (const directory of [V1_PROBES, V2_PROBES]) {
    for (const name of (await readdir(directory)).sort()) {
      if (!name.endsWith('.html') || name === 'surface-child.html') continue;
      names.push(name.replace(/\.html$/, ''));
    }
  }
  return names.sort();
}

export async function probeFile(name: string): Promise<{ file: string; directory: string }> {
  for (const directory of [V1_PROBES, V2_PROBES]) {
    const file = resolve(directory, name + '.html');
    try { await readFile(file); return { file, directory }; } catch { /* next directory */ }
  }
  throw new Error('Unknown probe ' + name);
}

export async function loadRun(path: string): Promise<Run> {
  const value: unknown = JSON.parse(await readFile(resolve(path, 'run.json'), 'utf8'));
  if (!value || typeof value !== 'object' || !('schema' in value) || value.schema !== 2) throw new Error(`Not a v2 run: ${path}`);
  return value as Run;
}

export async function findV2Baseline(os: Os, major: number): Promise<string> {
  for (const family of ['baselines-v2', 'references-v2']) {
    const directory = resolve(root, family, os);
    for (const version of await readdir(directory).catch(() => [])) {
      if (!/^\d+(\.\d+){3}$/.test(version)) continue;
      const path = resolve(directory, version);
      const run = await loadRun(path).catch(() => null);
      if (!run || run.mode !== 'real' || run.hostOs !== os || run.captureContract !== CAPTURE_CONTRACT) continue;
      if (run.chromeMajor !== major) continue;
      if (run.suiteHash !== await suiteHash()) continue;
      return path;
    }
  }
  throw new Error(`No v2 genuine ${os} Chrome ${major} baseline for this suite`);
}

export function flatten(value: Json, prefix = ''): Map<string, Json> {
  const map = new Map<string, Json>();
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) map.set(prefix, value);
    for (const [key, child] of entries) for (const [path, item] of flatten(child as Json, prefix ? prefix + '.' + key : key)) map.set(path, item);
  } else map.set(prefix, value);
  return map;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
