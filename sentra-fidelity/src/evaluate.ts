import { resolve } from 'node:path';
import { readFile,writeFile } from 'node:fs/promises';
import { root,findBaseline,loadRun } from './common.js';
import { calibrate } from './calibrate.js';
import { run } from './run.js';
import { score } from './score.js';
const references=resolve(root,process.argv[2]??'references');
const calibrationPath=resolve(root,'reports','calibration.json');
// Freeze the threshold artifact before opening any profiled browser.
await calibrate({references,out:calibrationPath});
const stock=await run({real:true,out:resolve(root,'runs','linux-host')});
const observed=await loadRun(stock);if(observed.hostOs!=='linux')throw new Error('Primary evaluation requires Linux host');
const ceiling=await score({baseline:await findBaseline({os:'linux',major:observed.chromeMajor}),actual:stock,out:resolve(root,'reports','proof-repeat-linux'),calibrationPath});
if(Object.values(ceiling.categories).some(c=>c.score===null||c.score<99))throw new Error('Linux repeatability below 99%; fix harness before profile tuning');
const windows=await findBaseline({os:'windows',major:observed.chromeMajor});
const negative=await score({baseline:windows,actual:stock,out:resolve(root,'reports','proof-linux-vs-windows'),calibrationPath});
if(!negative.mismatches.some(m=>['layout','text','input'].includes(m.category)&&m.classification!=='measurement-error'))throw new Error('Negative control too weak');
for(const target of ['windows','macos'] as const) {
 const baseline=await findBaseline({os:target,major:observed.chromeMajor});
 const output=await run({profileName:target,out:resolve(root,'runs','linux-profile-'+target)});
 await score({baseline,actual:output,out:resolve(root,'reports','linux-profile-'+target),calibrationPath,unprofiled:stock,ceiling:resolve(references,'fidelity-'+target,'runs','repeat-real-4')});
}
await writeFile(resolve(root,'reports','proof.json'),JSON.stringify({linuxRepeat:ceiling.categories,substantiveLinuxWindowsMismatches:negative.mismatches.filter(m=>['layout','text','input'].includes(m.category)).length,calibrationHash:negative.calibrationHash,calibrationDecision:'Only nine genuine repeat pairs were read before profile capture. Fourth repeats are held out. Earlier provisional profile scores used a different, now retired fixed-pixel criterion.'},null,2)+'\n');
