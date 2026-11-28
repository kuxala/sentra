import { readFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { root, loadRun, findBaseline, escapeHtml } from './common.js';
import type { Json, Report, CategoryScore, Mismatch, PixelResult, Observation } from './types.js';
export const THRESHOLDS={boxToleranceCssPx:1,textToleranceCssPx:1,perceptualYiqThreshold:0.1,maximumDifferentPixelShare:0.01};
interface ScoreOptions { baseline: string; actual: string; out: string }
interface PixelComparison { differentShare: number; passed: boolean; diff: PNG }
export function pixelComparison(a: PNG,b: PNG): PixelComparison {
 const width=Math.max(a.width,b.width),height=Math.max(a.height,b.height);const diff=new PNG({width,height});let different=0;
 for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
  const ai=(y*a.width+x)*4,bi=(y*b.width+x)*4,di=(y*width+x)*4;
  let mismatch=x>=a.width||x>=b.width||y>=a.height||y>=b.height;
  if(!mismatch) {
   const dr=(a.data[ai]!-b.data[bi]!),dg=(a.data[ai+1]!-b.data[bi+1]!),db=(a.data[ai+2]!-b.data[bi+2]!);
   const yy=.29889531*dr+.58662247*dg+.11448223*db,ii=.59597799*dr-.27417610*dg-.32180189*db,qq=.21147017*dr-.52261711*dg+.31114694*db;
   const delta=.5053*yy*yy+.299*ii*ii+.1957*qq*qq;
   mismatch=delta>35215*THRESHOLDS.perceptualYiqThreshold**2 || a.data[ai+3]!==b.data[bi+3];
  }
  if(mismatch)different++;
  diff.data[di]=mismatch?240:225;diff.data[di+1]=mismatch?20:225;diff.data[di+2]=mismatch?60:225;diff.data[di+3]=255;
 }
 const differentShare=different/(width*height);return {differentShare,passed:differentShare<=THRESHOLDS.maximumDifferentPixelShare,diff};
}
function flatten(value: Json,prefix=''): Map<string,Json> { const map=new Map<string,Json>(); if(value!==null && typeof value==='object') {const entries=Object.entries(value);if(!entries.length)map.set(prefix,value);for(const [key,child] of entries)for(const [path,v] of flatten(child, prefix?prefix+'.'+key:key))map.set(path,v);}else map.set(prefix,value); return map; }
function reason(options: {probe: string; category: string; field: string}): string {
 if(options.category==='pixels')return 'Flags/CDP cannot reproduce all target font rasterization, emoji assets, native controls and OS graphics; no CSS repainting or screenshot editing is used.';
 if(options.probe.startsWith('text-'))return 'Named/system/emoji font availability and native font metrics cannot generally be replaced through flags/CDP; no proprietary fonts installed.';
 if(options.probe.includes('select-all')||options.probe.includes('copy'))return 'Actual host keyboard bindings persist; changing reported platform does not replace the OS input implementation.';
 if(options.category==='layout')return 'Native control/font/scrollbar geometry remains host-specific after available profile flags and generic-font settings.';
 return 'Residual observable mismatch after the declared flags/CDP overrides; no Chromium patch or JavaScript identity shim used.';
}
export async function score(options: ScoreOptions): Promise<Report> {
 const baseline=await loadRun(options.baseline),actual=await loadRun(options.actual);
 if(baseline.mode!=='real')throw new Error('Baseline must be a stock --real capture');
 if(baseline.chromeMajor!==actual.chromeMajor)throw new Error(`Chrome major mismatch: ${baseline.chromeMajor} vs ${actual.chromeMajor}`);
 if(baseline.suiteHash!==actual.suiteHash)throw new Error('Probe suite hashes differ; capture a new genuine baseline for this suite. Existing baselines must not be edited.');
 if(actual.profile && actual.profile.targetOs!==baseline.hostOs)throw new Error('Profile target OS does not match the genuine baseline');
 const namesA=baseline.observations.map(o=>o.probe).sort().join('|'),namesB=actual.observations.map(o=>o.probe).sort().join('|');
 if(namesA!==namesB || new Set(baseline.observations.map(o=>o.probe)).size!==baseline.observations.length)throw new Error('Missing, extra or duplicate probes');
 const categories:Record<string,CategoryScore>=Object.fromEntries(['layout','text','pixels','identity','input'].map(k=>[k,{passed:0,total:0,score:null}]));
 const mismatches:Mismatch[]=[];const pixels:PixelResult[]=[];
 const out=resolve(options.out);await mkdir(out,{recursive:true});await mkdir(resolve(out,'images'),{recursive:true});
 function count(category:string,passed:boolean):void { const c=categories[category]!;c.total++;if(passed)c.passed++; }
 function mismatch(options:{category:string;probe:string;field:string;expected:Json;actual:Json;error?:boolean}):void {mismatches.push({...options,classification:options.error?'measurement-error':'not-simulable',reason:options.error?'Probe/capture failed; not evidence of an OS compatibility defect.':reason(options)});}
 for(const expected of baseline.observations) {
  const observed=actual.observations.find(o=>o.probe===expected.probe)!;
  if(expected.category!==observed.category)throw new Error(`Category changed: ${expected.probe}`);
  if(expected.error || observed.error) { for(const category of new Set(['layout','pixels',expected.category]))count(category,false);mismatch({category:expected.category,probe:expected.probe,field:'capture',expected:expected.error??'success',actual:observed.error??'success',error:true});continue; }
  const actualBoxes=new Map(observed.boxes.map(e=>[e.key,e]));
  for(const box of expected.boxes) {
   const other=actualBoxes.get(box.key);actualBoxes.delete(box.key);
   const pass=other && (['x','y','width','height'] as const).every(k=>Math.abs(box.box[k]-other.box[k])<=THRESHOLDS.boxToleranceCssPx);
   count('layout',Boolean(pass));if(!pass)mismatch({category:'layout',probe:expected.probe,field:'box.'+box.key,expected:box.box as unknown as Json,actual:other?.box as unknown as Json ?? null});
  }
  for(const extra of actualBoxes.values()) {count('layout',false);mismatch({category:'layout',probe:expected.probe,field:'extra-box.'+extra.key,expected:null,actual:extra.box as unknown as Json});}
  const a=flatten(expected.value),b=flatten(observed.value);
  for(const field of new Set([...a.keys(),...b.keys()])) {
   const av=a.get(field),bv=b.get(field);
   const pass=expected.category==='text' && typeof av==='number' && typeof bv==='number' ? Math.abs(av-bv)<=THRESHOLDS.textToleranceCssPx : JSON.stringify(av)===JSON.stringify(bv);
   // Layout JSON is diagnostic; layout score's denominator is only element boxes.
   if(expected.category!=='layout')count(expected.category,pass);
   if(!pass)mismatch({category:expected.category,probe:expected.probe,field,expected:av??null,actual:bv??null});
  }
  try {
   const pa=PNG.sync.read(await readFile(resolve(options.baseline,expected.screenshot))),pb=PNG.sync.read(await readFile(resolve(options.actual,observed.screenshot)));
   const result=pixelComparison(pa,pb);count('pixels',result.passed);
   const prefix='images/'+expected.probe;await copyFile(resolve(options.baseline,expected.screenshot),resolve(out,prefix+'-expected.png'));await copyFile(resolve(options.actual,observed.screenshot),resolve(out,prefix+'-actual.png'));await writeFile(resolve(out,prefix+'-diff.png'),PNG.sync.write(result.diff));
   pixels.push({probe:expected.probe,differentShare:result.differentShare,passed:result.passed,baseline:prefix+'-expected.png',actual:prefix+'-actual.png',diff:prefix+'-diff.png'});
   if(!result.passed)mismatch({category:'pixels',probe:expected.probe,field:'screenshot',expected:{maximumDifferentPixelShare:THRESHOLDS.maximumDifferentPixelShare,width:pa.width,height:pa.height},actual:{differentShare:result.differentShare,width:pb.width,height:pb.height}});
  } catch(error) {count('pixels',false);mismatch({category:'pixels',probe:expected.probe,field:'screenshot-read',expected:'readable PNG',actual:String(error),error:true});}
 }
 for(const c of Object.values(categories))c.score=c.total?100*c.passed/c.total:null;
 const report:Report={baseline:resolve(options.baseline),actual:resolve(options.actual),baselineOs:baseline.hostOs,actualOs:actual.hostOs,chromeMajor:baseline.chromeMajor,versions:[baseline.chromeVersion,actual.chromeVersion],thresholds:THRESHOLDS as unknown as Json,categories,mismatches,pixels,notSimulable:actual.mode==='profile'?mismatches.filter(m=>m.classification==='not-simulable'):[],caveats:[...actual.limitations,'Not-simulable means residual under these declared flags/CDP controls, not a proof of impossibility under all future implementations.','Profile identity may be copied from its training/reference baseline. Exact identity matching is not independent validation of rendering or OS behavior.','Scores are development-fixture observations, not whole-OS fidelity or real device coverage.','Pixels are full-viewport comparisons; small localized defects may fall below the fixed 1% screenshot criterion. Inspect named geometry/text mismatches and diff images.','Same Chrome major required; patch versions, OS builds and installed fonts can still differ.',...(baseline.harnessHash!==actual.harnessHash?['Harness hashes differ; review harness changes before interpreting scores.']:[])]};
 await writeFile(resolve(out,'report.json'),JSON.stringify(report,null,2)+'\n');
 const e=escapeHtml;const rows=Object.entries(categories).map(([k,v])=>`<tr><td>${e(k)}</td><td>${v.score?.toFixed(2)??'N/A'}%</td><td>${v.passed}/${v.total}</td></tr>`).join('');
 const details=mismatches.map(m=>`<tr><td>${e(m.category)}</td><td>${e(m.probe)}<br>${e(m.field)}</td><td><pre>${e(JSON.stringify(m.expected,null,2))}</pre></td><td><pre>${e(JSON.stringify(m.actual,null,2))}</pre></td><td>${e(m.classification)}<br>${e(m.reason)}</td></tr>`).join('');
 const gallery=pixels.filter(p=>p.differentShare>0).map(p=>`<details><summary>${e(p.probe)}: ${(100*p.differentShare).toFixed(3)}% different pixels (${p.passed?'within fixed threshold':'failed'})</summary><div class="images">${[p.baseline,p.actual,p.diff].map(src=>`<figure><img src="${src}" alt="${e(src)}"><figcaption>${e(src)}</figcaption></figure>`).join('')}</div></details>`).join('');
 await writeFile(resolve(out,'report.html'),`<!doctype html><meta charset="utf-8"><title>Sentra fidelity</title><style>body{font:15px system-ui;margin:32px;color:#17202b}table{border-collapse:collapse;width:100%;margin:20px 0}td,th{border:1px solid #ccd3dd;padding:8px;text-align:left;vertical-align:top}pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;max-width:380px}.images{display:flex;gap:12px}.images figure{margin:8px 0;flex:1;min-width:0}.images img{width:100%}summary{padding:10px;background:#eef2f6;cursor:pointer}li{margin:6px 0}</style><h1>Sentra fidelity</h1><p>Baseline: ${e(baseline.hostOs)} / Chrome ${e(baseline.chromeVersion)}<br>Actual: ${e(actual.hostOs)} / Chrome ${e(actual.chromeVersion)} / ${e(actual.profile?.name??'stock real')}</p><p>No overall score. Fixed thresholds: ${e(JSON.stringify(THRESHOLDS))}</p><table><tr><th>Category</th><th>Score</th><th>Passed / observations</th></tr>${rows}</table><h2>Limits</h2><ul>${report.caveats.map(c=>`<li>${e(c)}</li>`).join('')}</ul><h2>Every mismatch (${mismatches.length})</h2><table><tr><th>Category</th><th>Probe / field</th><th>Expected</th><th>Actual</th><th>Classification / reason</th></tr>${details}</table><h2>Screenshot differences</h2>${gallery}`);
 console.log(JSON.stringify({report:resolve(out,'report.html'),categories,mismatches:mismatches.length}));return report;
}
function arg(name:string):string|undefined {const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:undefined;}
async function main():Promise<void> {const actual=arg('--run')??(await readFile(resolve(root,'.last-profile'),'utf8')).trim();const run=await loadRun(actual);const baseline=arg('--baseline')??run.baselineSource??await findBaseline({os:run.profile?.targetOs??run.hostOs,major:run.chromeMajor});await score({baseline,actual,out:arg('--out')??resolve(root,'reports',basename(actual))});}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(error=>{console.error(String(error));process.exitCode=1;});
