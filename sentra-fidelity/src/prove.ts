import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { root,loadRun,findBaseline } from './common.js';
import { score } from './score.js';
function arg(name:string):string|undefined {const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:undefined;}
const repeat=resolve(arg('--repeat')??(await readFile(resolve(root,'.last-real'),'utf8')).trim());
const actual=await loadRun(repeat);const baseline=arg('--baseline')??await findBaseline({os:actual.hostOs,major:actual.chromeMajor});
if(resolve(baseline)===resolve(repeat))throw new Error('Repeatability requires a separate real capture, not the baseline itself.');
const report=await score({calibrationPath:arg('--calibration'),baseline,actual:repeat,out:resolve(root,'reports','proof-repeat-'+actual.hostOs)});
const repeatPass=Object.values(report.categories).every(c=>c.score!==null&&c.score>=99)&&!report.mismatches.some(m=>m.classification==='measurement-error');
let crossStatus='not run: supply --windows-baseline PATH on a genuine Linux real repeat';
const windows=arg('--windows-baseline');
if(windows) {
 if(actual.hostOs!=='linux'||actual.mode!=='real')throw new Error('Negative control requires a genuine Linux --real run');
 const reference=await loadRun(windows);if(reference.hostOs!=='windows'||reference.mode!=='real')throw new Error('Negative control requires genuine Windows baseline');
 const cross=await score({calibrationPath:arg('--calibration'),baseline:windows,actual:repeat,out:resolve(root,'reports','proof-linux-vs-windows')});
 const substantive=cross.mismatches.filter(m=>['layout','text','input'].includes(m.category)&&m.classification!=='measurement-error');
 if(!substantive.length)throw new Error('Negative control failed: no substantive OS difference detected');
 crossStatus=`passed: ${substantive.length} layout/text/input mismatches`;
}
await writeFile(resolve(root,'reports','proof-'+actual.hostOs+'.json'),JSON.stringify({repeatPass,crossStatus,repeatCategories:report.categories},null,2)+'\n');
if(!repeatPass)throw new Error('Repeatability control failed; fix probes before tuning profiles');
console.log('Repeatability passed; '+crossStatus);
