import { readFile,writeFile,unlink,mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { root,hostOs,findBaseline,loadRun } from './common.js';
import { run } from './run.js';
import { score } from './score.js';
import type { Profile,Report } from './types.js';
interface Candidate { name:string; configuration:Profile; report:Report }
function arg(name:string):string|undefined{const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:undefined;}
const target=process.argv[2];if(!target||!['windows','macos'].includes(target))throw new Error('Usage: tsx src/tune.ts windows|macos');
const original=JSON.parse(await readFile(resolve(root,'profiles',target+'.json'),'utf8')) as Profile;
const stamp=Date.now(); const candidates:Candidate[]=[];
// Predeclared search: three scrollbar modes × declared/native generic font settings.
for(const scrollbarStyle of ['native','classic','overlay'] as const)for(const fontMode of Object.keys(original.fonts).length?['declared','native']:['native']) {
 const name=`candidate-${target}-${scrollbarStyle}-${fontMode}`;
 const configuration:Profile={...original,name,scrollbarStyle,fonts:fontMode==='native'?{}:original.fonts};
 const file=resolve(root,'profiles',name+'.json');await writeFile(file,JSON.stringify(configuration,null,2));
 try {
  const output=await run({profileName:name,out:resolve(root,'runs',`tune-${stamp}-${name}`)});
  const actual=await loadRun(output);const baseline=actual.baselineSource??await findBaseline({os:original.targetOs,major:actual.chromeMajor});
  const report=await score({calibrationPath:arg('--calibration'),unprofiled:arg('--unprofiled'),ceiling:arg('--ceiling'),baseline,actual:output,out:resolve(root,'reports',`tune-${stamp}-${name}`)});
  candidates.push({name,configuration,report});
 }finally{await unlink(file);}
}
function dominates(a:Candidate,b:Candidate):boolean { const keys=Object.keys(a.report.categories);return keys.every(k=>(a.report.categories[k]!.score??-1)>=(b.report.categories[k]!.score??-1))&&keys.some(k=>(a.report.categories[k]!.score??-1)>(b.report.categories[k]!.score??-1)); }
const pareto=candidates.filter(c=>!candidates.some(other=>dominates(other,c)));
await mkdir(resolve(root,'reports'),{recursive:true});
await writeFile(resolve(root,'reports',`tuning-${hostOs()}-${target}.json`),JSON.stringify({search:'Predeclared scrollbar native/classic/overlay and declared/native generic fonts. No overall score. Pareto dominance across all category scores.',candidates:candidates.map(c=>({name:c.name,profile:c.configuration,categories:c.report.categories,comparison:c.report.comparison,layoutTextAnalysis:c.report.layoutTextAnalysis,report:c.report.actual,mismatchCount:c.report.mismatches.length})),pareto:pareto.map(c=>c.name),limitations:'Development-set tuning only; this finite search is not a proof of the best possible CDP configuration. No baseline or thresholds changed.'},null,2)+'\n');
console.log('Pareto candidates: '+pareto.map(c=>c.name).join(', '));
