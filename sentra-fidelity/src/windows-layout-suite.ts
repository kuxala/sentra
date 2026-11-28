import { resolve } from 'node:path';
import { run } from '../analysis/font-and-capture-experiments/src/capture.js';
import { root } from './common.js';
const out = resolve(process.env.LAYOUT_OUTPUT ?? 'windows-layout/results');
const mode = process.argv[2];
if (!['native', 'stock', 'profile'].includes(mode ?? '')) throw new Error('Choose native, stock or profile');
const profile = mode === 'profile';
if (profile) {
  process.env.SENTRA_WORKER_IDENTITY_SHIM = '1';
  process.env.SENTRA_WORKER_HEADERS = '1';
  process.env.SENTRA_SW_RESUME_EARLY = '1';
  process.env.SENTRA_SHARED_FETCH = '1';
}
for (const suite of ['full', 'webfonts']) {
  for (let repeat = 0; repeat < (mode === 'native' ? 2 : 1); repeat++) {
    await run({ real: !profile, profileName: profile ? 'windows-layout' : undefined, baseline: profile ? process.env.WINDOWS_BASELINE : undefined, out: resolve(out, mode!, suite, 'repeat-' + repeat), probeDirectory: suite === 'webfonts' ? resolve(root, 'windows-layout/probes') : undefined });
  }
}
