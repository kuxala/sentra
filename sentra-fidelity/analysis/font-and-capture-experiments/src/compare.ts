import { readFile,writeFile,mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import { pixelComparison } from '../../../src/score.js';
import type { Run,Json,CategoryScore,Calibration } from '../../../src/types.js';
export interface V2Run extends Omit<Run,'headless'> { headless:boolean;identityPreflight?:{passedCount:number;total:number;passed:boolean;checks:unknown[]};fontPreferences:unknown;experimentalSettings:unknown }
export interface NamedMismatch { category:string;probe:string;field:string;expected:unknown;actual:unknown }
export interface PairResult { categories:Record<string,CategoryScore>;mismatches:NamedMismatch[];pixels:unknown[];meanDifferentShare:number;versions:string[];host:string;architecture:string;mode:string;referenceArchitecture:string }
export const root=resolve(import.meta.dirname,'..');
interface Split { tuning:string[];heldOut:string[];files:Record<string,string> }
export async function load(path:string):Promise<V2Run>{return JSON.parse(await readFile(resolve(path,'run.json'),'utf8')) as V2Run;}
function flat(value:Json,prefix=''):Map<string,Json>{const result=new Map<string,Json>();if(value!==null&&typeof value==='object'){if(Object.entries(value).length===0)result.set(prefix,value);for(const [key,child]of Object.entries(value))for(const [p,v]of flat(child,prefix?prefix+'.'+key:key))result.set(p,v);}else result.set(prefix,value);return result;}
interface PairOptions { reference:string;actual:string;set:'tuning'|'heldOut'|'all' }
export async function compare({reference,actual,set}:PairOptions):Promise<PairResult>{
 const expected=await load(reference),candidate=await load(actual);if(expected.chromeMajor!==candidate.chromeMajor)throw Error('Chrome major mismatch');if(expected.suiteHash!==candidate.suiteHash)throw Error('Suite hashes differ');if(expected.captureContract!==candidate.captureContract)throw Error('Capture contracts differ');
 const split=JSON.parse(await readFile(resolve(root,'split.json'),'utf8')) as Split;const names=new Set(set==='all'?Object.keys(split.files):split[set]);
 const calibration=JSON.parse(await readFile(resolve(root,'../../calibration.json'),'utf8')) as Calibration;
 const categories:Record<string,CategoryScore>=Object.fromEntries(['layout','text','input','identity','pixels'].map(c=>[c,{passed:0,total:0,score:null}]));const mismatches:NamedMismatch[]=[],pixels:unknown[]=[];let share=0;
 function count(category:string,pass:boolean):void{categories[category]!.total++;if(pass)categories[category]!.passed++;}
 function miss(m:NamedMismatch):void{mismatches.push(m);}
 for(const e of expected.observations.filter(o=>names.has(o.probe+'.html'))){const a=candidate.observations.find(o=>o.probe===e.probe);if(!a||e.error||a.error){miss({category:'infrastructure',probe:e.probe,field:'capture',expected:e.error??'ok',actual:a?.error??'missing'});continue;}
 const boxes=new Map(a.boxes.map(b=>[b.key,b]));for(const box of e.boxes){const b=boxes.get(box.key);boxes.delete(box.key);if(box.box.width*box.box.height===0&&(!b||b.box.width*b.box.height===0))continue;const pass=Boolean(b&&(['x','y','width','height']as const).every(k=>Math.abs(box.box[k]-b.box[k])<=1));count('layout',pass);if(!pass)miss({category:'layout',probe:e.probe,field:box.key,expected:box.box,actual:b?.box??null});}
 for(const b of boxes.values()){if(!b.box.width||!b.box.height)continue;count('layout',false);miss({category:'layout',probe:e.probe,field:'extra:'+b.key,expected:null,actual:b.box});}
 if(e.category==='text'||e.category==='input'){const x=flat(e.value),y=flat(a.value);for(const key of new Set([...x.keys(),...y.keys()])){const v=x.get(key),w=y.get(key);if(e.category==='text'&&!(typeof v==='number'&&typeof w==='number'))continue;const pass=e.category==='text'?(key.toLowerCase().includes('linecount')?v===w:Math.abs(Number(v)-Number(w))<=1):JSON.stringify(v)===JSON.stringify(w);count(e.category,pass);if(!pass)miss({category:e.category,probe:e.probe,field:key,expected:v,actual:w});}}
 const diff=pixelComparison(PNG.sync.read(await readFile(resolve(reference,e.screenshot))),PNG.sync.read(await readFile(resolve(actual,a.screenshot))),calibration.probes[e.probe]?.allowedDifferentPixels??1);count('pixels',diff.passed);share+=diff.differentShare;pixels.push({probe:e.probe,passed:diff.passed,differingPixels:diff.differentPixels,differingShare:diff.differentShare,frozenAllowedDifferentPixels:calibration.probes[e.probe]?.allowedDifferentPixels??1});if(!diff.passed)miss({category:'pixels',probe:e.probe,field:'screenshot',expected:calibration.probes[e.probe]?.allowedDifferentPixels??1,actual:diff.differentPixels});
 }
 // Identity is a surface-consistency gate, never fitted navigator equality. The fresh held-out set has no identity probes.
 if(set!=='heldOut'){const gate=candidate.identityPreflight;if(gate){categories.identity={passed:gate.passedCount,total:gate.total,score:null};if(!gate.passed)miss({category:'identity',probe:'identity-preflight',field:'all-surfaces',expected:'all surfaces coherent',actual:gate});}}
 for(const c of Object.values(categories))c.score=c.total?100*c.passed/c.total:null;
 return {categories,mismatches,pixels,meanDifferentShare:pixels.length?share/pixels.length:0,versions:[expected.chromeVersion,candidate.chromeVersion],host:candidate.hostOs,architecture:candidate.architecture,mode:candidate.headless?'headless':'headed',referenceArchitecture:expected.architecture};
}
interface ExperimentOptions { reference:string;stock:string;profile:string;ceiling:string;parent?:string;set:'tuning'|'heldOut'|'all';out:string }
export async function experiment(options:ExperimentOptions):Promise<unknown>{
 const stock=await compare({reference:options.reference,actual:options.stock,set:options.set}),profile=await compare({reference:options.reference,actual:options.profile,set:options.set}),ceiling=await compare({reference:options.reference,actual:options.ceiling,set:options.set});const parent=options.parent?await compare({reference:options.reference,actual:options.parent,set:options.set}):stock;
 const key=(m:NamedMismatch):string=>[m.category,m.probe,m.field].join(':');const before=new Set(parent.mismatches.map(key)),after=new Set(profile.mismatches.map(key));
 const result={inputs:options,set:options.set,stock,profile,ceiling,changes:{fixed:parent.mismatches.filter(m=>!after.has(key(m))),remaining:profile.mismatches.filter(m=>before.has(key(m))),introduced:profile.mismatches.filter(m=>!before.has(key(m)))},limitations:['No overall score; text/layout overlap','Held-out has only fresh text/layout probes, no independent input/identity coverage','Identity is consistency, not OS fidelity','Same Chrome major; patches/architecture recorded, not silently equivalent']};
 await mkdir(resolve(options.out,'..'),{recursive:true});await writeFile(options.out,JSON.stringify(result,null,2)+'\n',{flag:'wx'});return result;
}
const arg=(name:string):string|undefined=>{const i=process.argv.indexOf(name);return i<0?undefined:process.argv[i+1];};
if(process.argv[1]&&resolve(process.argv[1])===resolve(import.meta.filename)){
 const set=(arg('--set')??'tuning')as PairOptions['set'];if(set==='heldOut'||set==='all'){const decision=await readFile(resolve(root,'decisions.json'));const frozen=(await readFile(resolve(root,'decisions.json.sha256'),'utf8')).trim();if(createHash('sha256').update(decision).digest('hex')!==frozen)throw Error('Held-out requires immutable decision freeze');}
 const result=await experiment({reference:arg('--reference')!,stock:arg('--stock')!,profile:arg('--profile')!,ceiling:arg('--ceiling')!,parent:arg('--parent'),set,out:arg('--out')!});console.log(JSON.stringify(result));
}
