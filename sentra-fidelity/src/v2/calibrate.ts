import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { CAPTURE_CONTRACT, loadRun, root, suiteHash, splitHash } from './common.js';
import { pixelComparison, THRESHOLDS } from '../score.js';
import type { Calibration, Os } from './types.js';

export type CaptureMode = 'headless' | 'headed';

export async function captureHash(path: string): Promise<string> {
  const run = await loadRun(path);
  const hash = createHash('sha256');
  hash.update(await readFile(resolve(path, 'run.json')));
  for (const observation of run.observations) {
    if (observation.error) throw new Error(`Control probe error ${observation.probe}: ${observation.error}`);
    hash.update(observation.probe);
    hash.update(await readFile(resolve(path, observation.screenshot)));
  }
  return hash.digest('hex');
}

export async function calibrate(options: { references: string; mode: CaptureMode; out: string }): Promise<Calibration> {
  const result: Calibration = {
    schema: 2, captureContract: CAPTURE_CONTRACT, chromeMajor: 0, suiteHash: '', splitHash: '',
    method: 'Per probe: largest different-pixel count across three genuine repeat pairs per OS, same capture mode, plus one physical pixel. No profile capture is read.',
    perceptualYiqThreshold: THRESHOLDS.perceptualYiqThreshold, noiseMarginPixels: 1, controls: [], probes: {}
  };
  for (const os of ['linux', 'windows', 'macos'] as Os[]) {
    const base = resolve(options.references, os, options.mode);
    const baseline = resolve(base, 'baseline');
    const real = await loadRun(baseline);
    if (real.mode !== 'real' || real.headed !== (options.mode === 'headed') || real.hostOs !== os || real.captureContract !== CAPTURE_CONTRACT) throw new Error(`Calibration requires genuine ${options.mode} ${os} controls`);
    if (result.chromeMajor && (result.chromeMajor !== real.chromeMajor || result.suiteHash !== real.suiteHash)) throw new Error('Calibration controls differ in major/suite');
    result.chromeMajor = real.chromeMajor;
    result.suiteHash = real.suiteHash;
    result.splitHash = real.splitHash;
    for (let index = 1; index <= 3; index++) {
      const repeatPath = resolve(base, `repeat-${index}`);
      const sample = await loadRun(repeatPath);
      if (sample.mode !== 'real' || sample.headed !== real.headed || sample.hostOs !== os || sample.chromeVersion !== real.chromeVersion || sample.suiteHash !== real.suiteHash) throw new Error('Invalid calibration repeat');
      result.controls.push({ os, mode: options.mode, baseline, repeat: repeatPath, baselineHash: await captureHash(baseline), repeatHash: await captureHash(repeatPath) });
      for (const observation of real.observations) {
        const other = sample.observations.find(entry => entry.probe === observation.probe);
        if (!other || observation.error || other.error) throw new Error('Calibration probe failed/missing');
        const a = PNG.sync.read(await readFile(resolve(baseline, observation.screenshot)));
        const b = PNG.sync.read(await readFile(resolve(repeatPath, other.screenshot)));
        if (a.width !== b.width || a.height !== b.height) throw new Error('Control image size changed for ' + observation.probe);
        const difference = pixelComparison(a, b);
        const prior = result.probes[observation.probe];
        const noise = Math.max(prior?.maximumNoisePixels ?? 0, difference.differentPixels);
        result.probes[observation.probe] = { width: a.width, height: a.height, maximumNoisePixels: noise, allowedDifferentPixels: noise + 1, samples: (prior?.samples ?? 0) + 1 };
      }
    }
  }
  if (result.suiteHash !== await suiteHash()) throw new Error('Calibration suite hash does not match the current suite');
  if (result.splitHash !== await splitHash()) throw new Error('Calibration split hash does not match the current split');
  await mkdir(resolve(options.out, '..'), { recursive: true });
  const data = JSON.stringify(result, null, 2) + '\n';
  await writeFile(options.out, data, { flag: 'wx' });
  await writeFile(options.out + '.sha256', createHash('sha256').update(data).digest('hex') + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ calibration: options.out, mode: options.mode, controls: result.controls.length, probes: Object.keys(result.probes).length, maximumNoisePixels: Math.max(...Object.values(result.probes).map(probe => probe.maximumNoisePixels)), sha256: createHash('sha256').update(data).digest('hex') }));
  return result;
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const references = argument('--references');
  const mode = argument('--mode') as CaptureMode | undefined;
  const out = argument('--out');
  if (!references || !mode || !out) throw new Error('Usage: tsx src/v2/calibrate.ts --references DIR --mode headless|headed --out FILE');
  calibrate({ references: resolve(root, references), mode, out: resolve(root, out) }).catch(error => { console.error(String(error)); process.exitCode = 1; });
}
