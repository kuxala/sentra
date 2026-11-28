import { readFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { createHash } from 'node:crypto';
import { root, loadRun, findBaseline, escapeHtml, CAPTURE_CONTRACT } from './common.js';
import type { Json, Report, CategoryScore, Mismatch, PixelResult, Observation, Calibration, LayoutTextAnalysis, ComparisonColumn } from './types.js';
export const THRESHOLDS={boxToleranceCssPx:1,textToleranceCssPx:1,perceptualYiqThreshold:0.1,noiseMarginPixels:1};
interface ScoreOptions { baseline: string; actual: string; out: string; calibrationPath?:string; unprofiled?:string; ceiling?:string }
interface PixelComparison { differentShare: number; differentPixels:number; passed: boolean; diff: PNG }
export function pixelComparison(a: PNG,b: PNG,allowedDifferentPixels=0): PixelComparison {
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
 const differentShare=different/(width*height);return {differentShare,differentPixels:different,passed:different<=allowedDifferentPixels,diff};
}
function flatten(value: Json,prefix=''): Map<string,Json> { const map=new Map<string,Json>(); if(value!==null && typeof value==='object') {const entries=Object.entries(value);if(!entries.length)map.set(prefix,value);for(const [key,child] of entries)for(const [path,v] of flatten(child, prefix?prefix+'.'+key:key))map.set(path,v);}else map.set(prefix,value); return map; }
function reason(options: {probe: string; category: string; field: string}): string {
 if(options.category==='pixels')return 'Flags/CDP cannot reproduce all target font rasterization, emoji assets, native controls and OS graphics; no CSS repainting or screenshot editing is used.';
 if(options.probe.startsWith('text-'))return 'Named/system/emoji font availability and native font metrics cannot generally be replaced through flags/CDP; no proprietary fonts installed.';
 if(options.category==='layout')return 'Native control/font/scrollbar geometry remains host-specific after available profile flags and generic-font settings.';
 if(options.category==='input'&&(options.probe.includes('select-all')||options.probe.includes('copy')||options.probe.includes('modifier')))return 'Actual host keyboard bindings persist; changing reported platform does not replace the OS input implementation.';
 return 'Residual observable mismatch after the declared flags/CDP overrides; no Chromium patch or JavaScript identity shim used.';
}
export async function score(options: ScoreOptions): Promise<Report> {
 const baseline=await loadRun(options.baseline),actual=await loadRun(options.actual);
 if(baseline.captureContract!==CAPTURE_CONTRACT||actual.captureContract!==CAPTURE_CONTRACT)throw new Error('Capture contract changed; capture new genuine baselines, never edit old captures.');
 const calibrationBytes=await readFile(options.calibrationPath??resolve(root,'calibration.json'));
 const calibrationHash=createHash('sha256').update(calibrationBytes).digest('hex');
 const frozenHash=(await readFile((options.calibrationPath??resolve(root,'calibration.json'))+'.sha256','utf8')).trim();
 if(calibrationHash!==frozenHash)throw new Error('Calibration hash changed after freezing');
 const calibration=JSON.parse(calibrationBytes.toString('utf8')) as Calibration;
 if(calibration.captureContract!==CAPTURE_CONTRACT||calibration.chromeMajor!==baseline.chromeMajor||calibration.suiteHash!==baseline.suiteHash||calibration.perceptualYiqThreshold!==THRESHOLDS.perceptualYiqThreshold)throw new Error('Calibration incompatible with comparison');
 let columns:Record<string,ComparisonColumn>|undefined;
 if(actual.mode==='profile') {
  if(!options.unprofiled||!options.ceiling)throw new Error('Profile scoring requires --unprofiled stock-host run and --ceiling held-out real target repeat.');
  const stock=await loadRun(options.unprofiled),ceiling=await loadRun(options.ceiling);
  if(stock.mode!=='real'||stock.hostOs!==actual.hostOs||stock.chromeVersion!==actual.chromeVersion)throw new Error('Unprofiled control must be genuine, same actual host OS and exact Chrome version');
  if(ceiling.mode!=='real'||ceiling.hostOs!==baseline.hostOs||ceiling.chromeVersion!==baseline.chromeVersion)throw new Error('Ceiling must be a genuine held-out target-OS repeat with exact baseline version');
  const {captureHash}=await import('./calibrate.js');
  if(calibration.controls.some(c=>c.repeatHash==='' ))throw new Error('Calibration lacks control hashes');
  const heldOutHash=await captureHash(options.ceiling);
  if(calibration.controls.some(c=>c.repeatHash===heldOutHash||c.baselineHash===heldOutHash))throw new Error('Ceiling reused a calibration capture; use held-out repeat 4');
  const floorReport=await score({baseline:options.baseline,actual:options.unprofiled,out:resolve(options.out,'unprofiled'),calibrationPath:options.calibrationPath});
  const ceilingReport=await score({baseline:options.baseline,actual:options.ceiling,out:resolve(options.out,'real-vs-real'),calibrationPath:options.calibrationPath});
  columns=Object.fromEntries(Object.keys(floorReport.categories).map(k=>[k,{unprofiled:floorReport.categories[k]!,profiled:{passed:0,total:0,score:null},realVsReal:ceilingReport.categories[k]!,gainPercentagePoints:null}]));
 }
 const layoutTextAnalysis:LayoutTextAnalysis={totalLayoutFailures:0,failuresInTextProbes:0,failuresWithMatchedText:0,failuresWithDifferentText:0,failuresWithoutComparableText:0,matchedTextBoxes:{passed:0,total:0,score:null},differentTextBoxes:{passed:0,total:0,score:null},detail:[],interpretation:'Conditional association, not causal attribution: text-match means identical content and canvas width/ink height within 1 CSS pixel. Scores are never summed. Font-linked and non-text geometry failures may overlap.'};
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
   if(box.box.width*box.box.height===0&&(!other||other.box.width*other.box.height===0))continue;
   const ta=box.textGeometry,tb=other?.textGeometry;
   const textMatches=ta&&tb ? ta.text===tb.text&&Math.abs(ta.width-tb.width)<=1&&Math.abs(ta.height-tb.height)<=1 : null;
   layoutTextAnalysis.detail.push({probe:expected.probe,element:box.key,textMatches,layoutMatches:Boolean(pass)});
   if(textMatches!==null){const metric=textMatches?layoutTextAnalysis.matchedTextBoxes:layoutTextAnalysis.differentTextBoxes;metric.total++;if(pass)metric.passed++;}
   if(!pass){layoutTextAnalysis.totalLayoutFailures++;if(expected.category==='text')layoutTextAnalysis.failuresInTextProbes++;if(textMatches===true)layoutTextAnalysis.failuresWithMatchedText++;else if(textMatches===false)layoutTextAnalysis.failuresWithDifferentText++;else layoutTextAnalysis.failuresWithoutComparableText++;}
   count('layout',Boolean(pass));if(!pass)mismatch({category:'layout',probe:expected.probe,field:'box.'+box.key,expected:box.box as unknown as Json,actual:other?.box as unknown as Json ?? null});
  }
  for(const extra of actualBoxes.values()) {if(extra.box.width*extra.box.height===0)continue;layoutTextAnalysis.totalLayoutFailures++;layoutTextAnalysis.failuresWithoutComparableText++;count('layout',false);mismatch({category:'layout',probe:expected.probe,field:'extra-box.'+extra.key,expected:null,actual:extra.box as unknown as Json});}
  const a=flatten(expected.value),b=flatten(observed.value);
  for(const field of new Set([...a.keys(),...b.keys()])) {
   const av=a.get(field),bv=b.get(field);
   const pass=expected.category==='text' && typeof av==='number' && typeof bv==='number' ? Math.abs(av-bv)<=THRESHOLDS.textToleranceCssPx : JSON.stringify(av)===JSON.stringify(bv);
   // Layout JSON is diagnostic; layout score's denominator is only element boxes.
   if(expected.category==='text'){if(field==='width'||field==='height')count('text',pass);}else if(expected.category!=='layout')count(expected.category,pass);
   if(!pass)mismatch({category:expected.category,probe:expected.probe,field,expected:av??null,actual:bv??null});
  }
  try {
   const pa=PNG.sync.read(await readFile(resolve(options.baseline,expected.screenshot))),pb=PNG.sync.read(await readFile(resolve(options.actual,observed.screenshot)));
   const noise=calibration.probes[expected.probe];if(!noise||noise.samples<9)throw new Error('Missing three-OS calibration for '+expected.probe);
   const allowed=pa.width===noise.width&&pa.height===noise.height?noise.allowedDifferentPixels:0;
   const result=pixelComparison(pa,pb,allowed);count('pixels',result.passed);
   const prefix='images/'+expected.probe;await copyFile(resolve(options.baseline,expected.screenshot),resolve(out,prefix+'-expected.png'));await copyFile(resolve(options.actual,observed.screenshot),resolve(out,prefix+'-actual.png'));await writeFile(resolve(out,prefix+'-diff.png'),PNG.sync.write(result.diff));
   pixels.push({probe:expected.probe,differentShare:result.differentShare,differentPixels:result.differentPixels,allowedDifferentPixels:allowed,passed:result.passed,baseline:prefix+'-expected.png',actual:prefix+'-actual.png',diff:prefix+'-diff.png'});
   if(!result.passed)mismatch({category:'pixels',probe:expected.probe,field:'screenshot',expected:{allowedDifferentPixels:allowed,maximumNoisePixels:noise.maximumNoisePixels,width:pa.width,height:pa.height},actual:{differentPixels:result.differentPixels,differentShare:result.differentShare,width:pb.width,height:pb.height}});
  } catch(error) {count('pixels',false);mismatch({category:'pixels',probe:expected.probe,field:'screenshot-read',expected:'readable PNG',actual:String(error),error:true});}
 }
 for(const c of Object.values(categories))c.score=c.total?100*c.passed/c.total:null;
 for(const c of [layoutTextAnalysis.matchedTextBoxes,layoutTextAnalysis.differentTextBoxes])c.score=c.total?100*c.passed/c.total:null;
 if(columns)for(const [k,c] of Object.entries(columns)){c.profiled=categories[k]!;c.gainPercentagePoints=c.profiled.score!==null&&c.unprofiled.score!==null?c.profiled.score-c.unprofiled.score:null;}
 const report:Report={calibrationHash,layoutTextAnalysis,...(columns?{comparison:{host:actual.hostOs,profile:actual.profile!.name,unprofiledRun:resolve(options.unprofiled!),realVsRealRun:resolve(options.ceiling!),categories:columns}}:{}),baseline:resolve(options.baseline),actual:resolve(options.actual),baselineOs:baseline.hostOs,actualOs:actual.hostOs,chromeMajor:baseline.chromeMajor,versions:[baseline.chromeVersion,actual.chromeVersion],thresholds:THRESHOLDS as unknown as Json,categories,mismatches,pixels,notSimulable:actual.mode==='profile'?mismatches.filter(m=>m.classification==='not-simulable'):[],caveats:[...actual.limitations,'Not-simulable means residual under these declared flags/CDP controls, not a proof of impossibility under all future implementations.','Profile identity may be copied from its training/reference baseline. Exact identity matching is not independent validation of rendering or OS behavior.','Scores are development-fixture observations, not whole-OS fidelity or real device coverage.','Screenshot thresholds were frozen from real-vs-real control noise only, before these profile scores; held-out repeats are not calibration inputs. Pixel color distance remains fixed YIQ 0.1.','Same Chrome major required; patch versions, OS builds and installed fonts can still differ.',...(baseline.harnessHash!==actual.harnessHash?['Harness hashes differ; review harness changes before interpreting scores.']:[])]};
 await writeFile(resolve(out,'report.json'),JSON.stringify(report,null,2)+'\n');
 const e=escapeHtml;
 const format=(v:CategoryScore)=>`${v.score?.toFixed(2)??'N/A'}% (${v.passed}/${v.total})`;
 const rows=Object.entries(categories).map(([k,v])=>columns?`<tr><td>${e(k)}</td><td>${format(columns[k]!.unprofiled)}</td><td>${format(v)}</td><td>${format(columns[k]!.realVsReal)}</td><td>${columns[k]!.gainPercentagePoints?.toFixed(2)} pp</td></tr>`:`<tr><td>${e(k)}</td><td>${format(v)}</td></tr>`).join('');
 const header=columns?'<tr><th>Category</th><th>Unprofiled host → target</th><th>Profiled host → target</th><th>Held-out real → real</th><th>Profile gain</th></tr>':'<tr><th>Category</th><th>Match (passed / total)</th></tr>';
 const details=mismatches.map(m=>`<tr><td>${e(m.category)}</td><td>${e(m.probe)}<br>${e(m.field)}</td><td><pre>${e(JSON.stringify(m.expected,null,2))}</pre></td><td><pre>${e(JSON.stringify(m.actual,null,2))}</pre></td><td>${e(m.classification)}<br>${e(m.reason)}</td></tr>`).join('');
 const gallery=pixels.filter(p=>p.differentShare>0).map(p=>`<details><summary>${e(p.probe)}: ${(100*p.differentShare).toFixed(3)}% different pixels (${p.passed?'within fixed threshold':'failed'})</summary><div class="images">${[p.baseline,p.actual,p.diff].map(src=>`<figure><img src="${src}" alt="${e(src)}"><figcaption>${e(src)}</figcaption></figure>`).join('')}</div></details>`).join('');
 await writeFile(resolve(out,'report.html'),`<!doctype html><meta charset="utf-8"><title>Sentra fidelity</title><style>body{font:15px system-ui;margin:32px;color:#17202b}table{border-collapse:collapse;width:100%;margin:20px 0}td,th{border:1px solid #ccd3dd;padding:8px;text-align:left;vertical-align:top}pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;max-width:380px}.images{display:flex;gap:12px}.images figure{margin:8px 0;flex:1;min-width:0}.images img{width:100%}summary{padding:10px;background:#eef2f6;cursor:pointer}li{margin:6px 0}</style><h1>Sentra fidelity</h1><p>Baseline: ${e(baseline.hostOs)} / Chrome ${e(baseline.chromeVersion)}<br>Execution host: ${e(actual.hostOs)} (${e(actual.architecture)}, ${e(actual.osRelease)}) / Chrome ${e(actual.chromeVersion)} / ${e(actual.profile?.name??'stock real')}</p><p>No overall score. Fixed thresholds: ${e(JSON.stringify(THRESHOLDS))}</p><p>Frozen screenshot calibration: ${e(calibrationHash)}</p><table>${header}${rows}</table><h2>Layout/text overlap</h2><p>${e(layoutTextAnalysis.interpretation)}</p><table><tr><th>Text metric condition</th><th>Boxes passing layout</th><th>Boxes failing layout</th></tr><tr><td>Text width/ink height match</td><td>${layoutTextAnalysis.matchedTextBoxes.passed}/${layoutTextAnalysis.matchedTextBoxes.total}</td><td>${layoutTextAnalysis.failuresWithMatchedText}</td></tr><tr><td>Text metrics differ</td><td>${layoutTextAnalysis.differentTextBoxes.passed}/${layoutTextAnalysis.differentTextBoxes.total}</td><td>${layoutTextAnalysis.failuresWithDifferentText}</td></tr><tr><td>No comparable visible text</td><td>See full box dump</td><td>${layoutTextAnalysis.failuresWithoutComparableText}</td></tr></table><p>${layoutTextAnalysis.failuresInTextProbes} of ${layoutTextAnalysis.totalLayoutFailures} layout failures are in text probes and therefore directly overlap the text category. Layout counts rendered positive-area boxes; text counts width/height only. These observations come from ${actual.observations.length} probes, not independent population samples. No scores are summed.</p><h2>Limits</h2><ul>${report.caveats.map(c=>`<li>${e(c)}</li>`).join('')}</ul><h2>Every mismatch (${mismatches.length})</h2><table><tr><th>Category</th><th>Probe / field</th><th>Expected</th><th>Actual</th><th>Classification / reason</th></tr>${details}</table><h2>Screenshot differences</h2>${gallery}`);
 console.log(JSON.stringify({report:resolve(out,'report.html'),categories,mismatches:mismatches.length}));return report;
}
function arg(name:string):string|undefined {const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:undefined;}
async function main():Promise<void> {const actual=arg('--run')??(await readFile(resolve(root,'.last-profile'),'utf8')).trim();const run=await loadRun(actual);const baseline=arg('--baseline')??run.baselineSource??await findBaseline({os:run.profile?.targetOs??run.hostOs,major:run.chromeMajor});const unprofiled=arg('--unprofiled')??(run.profile?(await readFile(resolve(root,'.last-real'),'utf8')).trim():undefined);const ceiling=arg('--ceiling')??(run.profile?resolve(root,'reference-ceilings',run.profile.targetOs,(await loadRun(baseline)).chromeVersion):undefined);await score({baseline,actual,out:arg('--out')??resolve(root,'reports',basename(actual)),calibrationPath:arg('--calibration'),unprofiled,ceiling});}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(error=>{console.error(String(error));process.exitCode=1;});
