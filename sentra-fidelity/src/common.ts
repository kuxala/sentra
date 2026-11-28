import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { platform } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Os, Run } from './types.js';
export const CAPTURE_CONTRACT='fidelity-v3-visible-text-geometry';
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export function hostOs(): Os { const os = platform(); if (os === 'darwin') return 'macos'; if (os === 'win32') return 'windows'; if (os === 'linux') return 'linux'; throw new Error(`Unsupported host ${os}`); }
export async function filesHash(directory: string): Promise<string> { const hash = createHash('sha256'); for (const name of (await readdir(directory)).sort()) { hash.update(name); hash.update((await readFile(resolve(directory, name),'utf8')).replaceAll('\r\n','\n')); } return hash.digest('hex'); }
export async function loadRun(path: string): Promise<Run> { const value: unknown = JSON.parse(await readFile(resolve(path, 'run.json'), 'utf8')); if (!value || typeof value !== 'object' || !('schema' in value) || value.schema !== 1 || !('observations' in value) || !Array.isArray(value.observations)) throw new Error(`Invalid run: ${path}`); return value as Run; }
export async function findBaseline(options: { os: Os; major?: number }): Promise<string> {
 const candidates: {path:string;version:number[]}[]=[];
 const suiteHash=await filesHash(resolve(root,'probes'));
 for(const family of ['baselines','reference-baselines']) {
  const dir=resolve(root,family,options.os);
  for(const name of await readdir(dir).catch(()=>[])) {
   if(!/^\d+(\.\d+){3}$/.test(name))continue;
   const path=resolve(dir,name),run=await loadRun(path);
   if(run.mode!=='real'||run.hostOs!==options.os||run.captureContract!==CAPTURE_CONTRACT||run.suiteHash!==suiteHash||(options.major!==undefined&&run.chromeMajor!==options.major))continue;
   candidates.push({path,version:name.split('.').map(Number)});
  }
 }
 candidates.sort((a,b)=>{for(let i=0;i<4;i++){const delta=(b.version[i]??0)-(a.version[i]??0);if(delta)return delta;}return 0;});
 if(!candidates[0])throw new Error(`No genuine ${options.os} Chrome ${options.major??''} baseline for this probe suite. Capture/download one; a different OS or suite cannot substitute.`);
 return candidates[0].path;
}
export function escapeHtml(value: string): string { return value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!)); }
