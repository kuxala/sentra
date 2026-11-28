import { readFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { createHash } from 'node:crypto';
import { CAPTURE_CONTRACT, loadRun, root, suiteHash, splitHash, flatten, escapeHtml } from './common.js';
import { pixelComparison, THRESHOLDS } from '../score.js';
import type { CategoryScore, Calibration, Category, Json, Mismatch, Observation, PixelResult, Report, Run, SetScore } from './types.js';

interface ScoreOptions {
  baseline: string; actual: string; out: string;
  calibrationPath: string; unprofiled?: string; ceiling?: string;
}

const DIAGNOSTIC_PROBES = new Set(['identity-surfaces']);

function emptyScore(): CategoryScore { return { passed: 0, total: 0, score: null }; }
function emptySet(): SetScore { return { layout: emptyScore(), text: emptyScore(), identity: emptyScore(), input: emptyScore(), pixels: { passed: 0, total: 0 } }; }

function bump(score: CategoryScore, pass: boolean): void { score.total++; if (pass) score.passed++; }
function finish(score: CategoryScore): void { score.score = score.total ? (100 * score.passed) / score.total : null; }

function reason(options: { category: string; probe: string; field: string }): string {
  if (options.category === 'pixels') return 'Residual rasterisation/anti-aliasing/asset difference; no image editing or repainting is used.';
  if (options.probe.startsWith('text-')) return 'Font file, font metrics, fallback chain or hinting remains different.';
  if (options.category === 'layout') return 'Native control, font metric or scrollbar geometry remains host-specific.';
  if (options.category === 'input') return 'Host input implementation remains different; changing reported identity does not replace the OS key/pointer handling.';
  return 'Residual observable mismatch after the declared settings.';
}

function numericPass(expected: Json, actual: Json, tolerance: number): boolean {
  return typeof expected === 'number' && typeof actual === 'number' ? Math.abs(expected - actual) <= tolerance : JSON.stringify(expected) === JSON.stringify(actual);
}

function isCountField(field: string): boolean { return field.endsWith('lineCount'); }

export async function score(options: ScoreOptions): Promise<Report> {
  const baseline = await loadRun(options.baseline);
  const actual = await loadRun(options.actual);
  if (baseline.captureContract !== CAPTURE_CONTRACT || actual.captureContract !== CAPTURE_CONTRACT) throw new Error('Capture contract changed; capture v2 baselines, never edit old ones.');
  const calibrationBytes = await readFile(options.calibrationPath);
  const calibrationHash = createHash('sha256').update(calibrationBytes).digest('hex');
  const frozenHash = (await readFile(options.calibrationPath + '.sha256', 'utf8')).trim();
  if (calibrationHash !== frozenHash) throw new Error('Calibration hash changed after freezing');
  const calibration = JSON.parse(calibrationBytes.toString('utf8')) as Calibration;
  if (calibration.captureContract !== CAPTURE_CONTRACT || calibration.chromeMajor !== baseline.chromeMajor) throw new Error('Calibration incompatible with comparison');
  if (calibration.suiteHash !== await suiteHash() || calibration.splitHash !== await splitHash()) throw new Error('Calibration was built for a different suite or split');
  if (baseline.headed !== actual.headed) throw new Error('Baseline and actual were captured in different modes (headed/headless)');
  if (baseline.mode !== 'real') throw new Error('Baseline must be a genuine capture');
  if (baseline.chromeMajor !== actual.chromeMajor) throw new Error(`Chrome major mismatch: ${baseline.chromeMajor} vs ${actual.chromeMajor}`);
  if (baseline.hostOs !== (actual.profile?.targetOs ?? baseline.hostOs)) throw new Error('Profile target OS does not match the genuine baseline');
  const namesA = baseline.observations.map(observation => observation.probe).sort().join('|');
  const namesB = actual.observations.map(observation => observation.probe).sort().join('|');
  if (namesA !== namesB) throw new Error('Missing or extra probes');

  let unprofiled: Run | null = null;
  let ceiling: Run | null = null;
  if (actual.mode === 'profile') {
    if (!options.unprofiled || !options.ceiling) throw new Error('Profile scoring requires --unprofiled and --ceiling');
    unprofiled = await loadRun(options.unprofiled);
    ceiling = await loadRun(options.ceiling);
    if (unprofiled.mode !== 'real' || unprofiled.hostOs !== actual.hostOs || unprofiled.chromeVersion !== actual.chromeVersion || unprofiled.headed !== actual.headed) throw new Error('Unprofiled control must be genuine, same host, same Chrome and same capture mode');
    if (ceiling.mode !== 'real' || ceiling.hostOs !== baseline.hostOs || ceiling.chromeVersion !== baseline.chromeVersion || ceiling.headed !== baseline.headed) throw new Error('Ceiling must be a genuine same-mode target repeat with the exact baseline version');
    const ceilingHash = await hashCapture(options.ceiling);
    if (calibration.controls.some(control => control.repeatHash === ceilingHash)) throw new Error('Ceiling reused a calibration capture');
  }

  const tuning = emptySet();
  const heldOut = emptySet();
  const categories: Record<string, CategoryScore> = { layout: emptyScore(), text: emptyScore(), identity: emptyScore(), input: emptyScore() };
  const mismatches: Mismatch[] = [];
  const pixels: PixelResult[] = [];
  const split = JSON.parse(await readFile(resolve(root, 'suite-v2', 'split.json'), 'utf8')) as { tuning: string[]; heldOut: string[] };
  const setOf = (probe: string): 'tuning' | 'held-out' => split.heldOut.includes(probe) ? 'held-out' : 'tuning';
  const sets = { tuning, 'held-out': heldOut } as const;
  const out = resolve(options.out);
  await mkdir(out, { recursive: true });
  await mkdir(resolve(out, 'images'), { recursive: true });

  const record = (category: string, probe: string, pass: boolean): void => {
    bump(categories[category]!, pass);
    const target = sets[setOf(probe)];
    if (category in target) bump(target[category as keyof SetScore] as CategoryScore, pass);
  };
  const mismatch = (entry: { category: string; probe: string; field: string; expected: Json; actual: Json; error?: boolean }): void => {
    mismatches.push({ ...entry, classification: entry.error ? 'measurement-error' : 'not-simulable', reason: entry.error ? 'Probe/capture failed; not evidence of a platform difference.' : reason(entry) });
  };

  for (const expected of baseline.observations) {
    const observed = actual.observations.find(observation => observation.probe === expected.probe)!;
    const set = setOf(expected.probe);
    if (expected.error || observed.error) {
      for (const category of new Set(['layout', 'text', expected.category])) { record(category, expected.probe, false); }
      mismatch({ category: expected.category, probe: expected.probe, field: 'capture', expected: expected.error ?? 'success', actual: observed.error ?? 'success', error: true });
      continue;
    }
    const actualBoxes = new Map(observed.boxes.map(entry => [entry.key, entry]));
    for (const box of expected.boxes) {
      const other = actualBoxes.get(box.key);
      actualBoxes.delete(box.key);
      if (box.box.width * box.box.height === 0 && (!other || other.box.width * other.box.height === 0)) continue;
      const pass = Boolean(other) && (['x', 'y', 'width', 'height'] as const).every(key => Math.abs(box.box[key] - other!.box[key]) <= THRESHOLDS.boxToleranceCssPx);
      record('layout', expected.probe, pass);
      if (!pass) mismatch({ category: 'layout', probe: expected.probe, field: 'box.' + box.key, expected: box.box as unknown as Json, actual: (other?.box ?? null) as unknown as Json });
    }
    for (const extra of actualBoxes.values()) {
      if (extra.box.width * extra.box.height === 0) continue;
      record('layout', expected.probe, false);
      mismatch({ category: 'layout', probe: expected.probe, field: 'extra-box.' + extra.key, expected: null, actual: extra.box as unknown as Json });
    }
    if (!DIAGNOSTIC_PROBES.has(expected.probe)) {
      const expectedFields = flatten(expected.value);
      const actualFields = flatten(observed.value);
      for (const field of new Set([...expectedFields.keys(), ...actualFields.keys()])) {
        const expectedValue = expectedFields.get(field) ?? null;
        const actualValue = actualFields.get(field) ?? null;
        let pass: boolean;
        if (expected.category === 'text') {
          if (typeof expectedValue !== 'number') continue;
          pass = numericPass(expectedValue, actualValue, isCountField(field) ? 0 : THRESHOLDS.textToleranceCssPx);
        } else if (expected.category === 'layout') {
          continue; // layout JSON is diagnostic; rendered boxes are the scored unit
        } else {
          pass = JSON.stringify(expectedValue) === JSON.stringify(actualValue);
        }
        record(expected.category, expected.probe, pass);
        if (!pass) mismatch({ category: expected.category, probe: expected.probe, field, expected: expectedValue, actual: actualValue });
      }
    }
    try {
      const imageA = PNG.sync.read(await readFile(resolve(options.baseline, expected.screenshot)));
      const imageB = PNG.sync.read(await readFile(resolve(options.actual, observed.screenshot)));
      const noise = calibration.probes[expected.probe];
      if (!noise || noise.samples < 9) throw new Error('Missing three-OS calibration for ' + expected.probe);
      const allowed = imageA.width === noise.width && imageA.height === noise.height ? noise.allowedDifferentPixels : 0;
      const result = pixelComparison(imageA, imageB, allowed);
      record('pixels', expected.probe, result.passed);
      sets[set].pixels.total++;
      if (result.passed) sets[set].pixels.passed++;
      const prefix = 'images/' + expected.probe;
      await copyFile(resolve(options.baseline, expected.screenshot), resolve(out, prefix + '-expected.png'));
      await copyFile(resolve(options.actual, observed.screenshot), resolve(out, prefix + '-actual.png'));
      await writeFile(resolve(out, prefix + '-diff.png'), PNG.sync.write(result.diff));
      pixels.push({ probe: expected.probe, differentShare: result.differentShare, differentPixels: result.differentPixels, allowedDifferentPixels: allowed, passed: result.passed, baseline: prefix + '-expected.png', actual: prefix + '-actual.png', diff: prefix + '-diff.png', set });
      if (!result.passed) mismatch({ category: 'pixels', probe: expected.probe, field: 'screenshot', expected: { allowedDifferentPixels: allowed, maximumNoisePixels: noise.maximumNoisePixels }, actual: { differentPixels: result.differentPixels, differentShare: result.differentShare } });
    } catch (error) {
      record('pixels', expected.probe, false);
      mismatch({ category: 'pixels', probe: expected.probe, field: 'screenshot-read', expected: 'readable PNG', actual: String(error), error: true });
    }
  }

  // Identity is a run-scoped surface-consistency check, not a reference-fitted field comparison.
  const identityScore = (() => {
    if (!actual.identity) return emptyScore();
    const scoreValue = emptyScore();
    for (const surface of actual.identity.surfaces) bump(scoreValue, surface.pass);
    for (const _unsupported of actual.identity.unsupported) bump(scoreValue, false);
    finish(scoreValue);
    return scoreValue;
  })();
  for (const key of ['layout', 'text', 'identity', 'input'] as const) finish(categories[key]!);
  categories.identity = identityScore;
  for (const set of [tuning, heldOut]) { for (const key of ['layout', 'text', 'input'] as const) finish(set[key]); set.identity = identityScore; }

  const keyOf = (entry: Mismatch): string => `${entry.category}|${entry.probe}|${entry.field}`;
  let fixed: string[] = [];
  let remaining: string[] = [];
  let introduced: string[] = [];
  if (unprofiled) {
    const stockMismatches = new Set((await score({ baseline: options.baseline, actual: options.unprofiled!, calibrationPath: options.calibrationPath, out: resolve(out, 'unprofiled') })).mismatches.map(keyOf));
    const profileKeys = new Set(mismatches.map(keyOf));
    fixed = [...stockMismatches].filter(key => !profileKeys.has(key)).sort();
    introduced = [...profileKeys].filter(key => !stockMismatches.has(key)).sort();
    remaining = [...profileKeys].filter(key => stockMismatches.has(key)).sort();
    await score({ baseline: options.baseline, actual: options.ceiling!, calibrationPath: options.calibrationPath, out: resolve(out, 'real-vs-real') });
  } else {
    remaining = mismatches.map(keyOf).sort();
  }

  const report: Report = {
    calibrationHash, suiteHash: await suiteHash(), splitHash: await splitHash(),
    baseline: resolve(options.baseline), actual: resolve(options.actual), unprofiled: options.unprofiled ?? null, ceiling: options.ceiling ?? null,
    baselineOs: baseline.hostOs, actualOs: actual.hostOs, chromeMajor: baseline.chromeMajor,
    versions: [baseline.chromeVersion, actual.chromeVersion], headed: actual.headed,
    tuning, heldOut, identity: actual.identity, categories, mismatches, pixels, fixed, remaining, introduced,
    caveats: [
      ...actual.limitations,
      'Layout counts rendered boxes; text counts numeric leaves (width/height within 1 px, lineCount exact); layout probe JSON is diagnostic.',
      'Identity is a surface-consistency check against the declared profile (or, for genuine runs, against the top document). It is not fitted to the target reference.',
      'Pixel cutoffs come from three-OS same-mode real repeats; headed and headless are calibrated separately.',
      'Tuning and held-out results are reported separately; no decision in this analysis used held-out observations.'
    ]
  };
  await writeFile(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await writeFile(resolve(out, 'report.html'), html(report));
  console.log(JSON.stringify({ report: resolve(out, 'report.json'), tuning, heldOut, pixels: { tuning: tuning.pixels, heldOut: heldOut.pixels }, mismatches: mismatches.length }));
  return report;
}

async function hashCapture(path: string): Promise<string> {
  const run = await loadRun(path);
  const hash = createHash('sha256');
  hash.update(await readFile(resolve(path, 'run.json')));
  for (const observation of run.observations) {
    hash.update(observation.probe);
    hash.update(await readFile(resolve(path, observation.screenshot)));
  }
  return hash.digest('hex');
}

function html(report: Report): string {
  const e = escapeHtml;
  const row = (label: string, score: CategoryScore): string => `<tr><td>${e(label)}</td><td>${score.passed}/${score.total}</td><td>${score.score?.toFixed(2) ?? 'n/a'}</td></tr>`;
  return `<!doctype html><meta charset="utf-8"><title>sentra fidelity v2</title><style>body{font:15px system-ui;margin:32px}table{border-collapse:collapse;margin:12px 0}td,th{border:1px solid #ccd3dd;padding:6px 10px}pre{white-space:pre-wrap}</style>
<h1>sentra fidelity v2</h1><p>${e(report.baselineOs)} reference ${e(report.versions[0] ?? '')} vs host ${e(report.actualOs)} ${e(report.versions[1] ?? '')} · ${report.headed ? 'headed' : 'headless'}</p>
<h2>Tuning</h2><table><tr><th>category</th><th>passed</th><th>%</th></tr>${row('layout', report.tuning.layout)}${row('text', report.tuning.text)}${row('input', report.tuning.input)}${row('identity', report.tuning.identity)}</table>
<h2>Held out</h2><table><tr><th>category</th><th>passed</th><th>%</th></tr>${row('layout', report.heldOut.layout)}${row('text', report.heldOut.text)}${row('input', report.heldOut.input)}${row('identity', report.heldOut.identity)}</table>
<h2>Fixed by the profile</h2><ul>${report.fixed.map(key => `<li>${e(key)}</li>`).join('') || '<li>none</li>'}</ul>
<h2>Newly introduced</h2><ul>${report.introduced.map(key => `<li>${e(key)}</li>`).join('') || '<li>none</li>'}</ul>
<h2>Remaining</h2><ul>${report.remaining.map(key => `<li>${e(key)}</li>`).join('') || '<li>none</li>'}</ul>`;
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const baseline = argument('--baseline');
  const actual = argument('--actual');
  const calibration = argument('--calibration');
  const out = argument('--out');
  if (!baseline || !actual || !calibration || !out) throw new Error('Usage: tsx src/v2/score.ts --baseline DIR --actual DIR --calibration FILE --out DIR [--unprofiled DIR --ceiling DIR]');
  score({ baseline: resolve(baseline), actual: resolve(actual), calibrationPath: resolve(calibration), out: resolve(out), unprofiled: argument('--unprofiled'), ceiling: argument('--ceiling') })
    .catch(error => { console.error(String(error)); process.exitCode = 1; });
}
