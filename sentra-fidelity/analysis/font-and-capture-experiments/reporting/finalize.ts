import { readFile,writeFile,mkdir,readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { experiment,compare,load,root } from '../src/compare.js';
import type { PairResult } from '../src/compare.js';
const project=resolve(root,'../..'),v2=resolve(project,'baselines/v2');
const decisions=JSON.parse(await readFile(resolve(root,'decisions.json'),'utf8')) as {windows:{selected:{id:string}};macos:{selected:{id:string}}};
const selections={windows:decisions.windows.selected.id,macos:decisions.macos.selected.id};
const targetPath=(target:string,id:string):string=>resolve(v2,'experiments',target,id);
const ref=(os:string,mode='headed',repeat=0):string=>resolve(v2,'references',os,mode,'repeat-'+repeat);
const exists=async(path:string):Promise<boolean>=>{try{await readFile(resolve(path,'run.json'));return true;}catch{return false;}};
const summaries:unknown[]=[];const rows:string[]=[];
interface Triple {stock:PairResult;profile:PairResult;ceiling:PairResult;changes:{fixed:unknown[];remaining:unknown[];introduced:unknown[]} }
const count=(r:PairResult,c:string):string=>`${r.categories[c]!.passed}/${r.categories[c]!.total}`;
for(const os of ['windows','macos'] as const){
 const ids=os==='windows'?['E1','E2','E3','E4-none','E4-slight','E8-windows']:['E1','E5','E6','E7','E8-macos'];
 const parents:Record<string,string|undefined>=os==='windows'?{E2:'E1',E3:'E2','E4-none':await exists(targetPath(os,'E3'))?'E3':'E2','E4-slight':'E4-none','E8-windows':selections.windows}:{E5:'E1',E6:'E5',E7:'E6','E8-macos':selections.macos};
 for(const id of ids)for(const set of ['tuning','heldOut'] as const){
 if(!await exists(targetPath(os,id))){rows.push(`| ${os} ${id} | ${set} | Unexecuted after preflight/command failure | — | — | — | — |`);continue;}
 const file=`${os}-${id}-final-${set}.json`;const result=await experiment({reference:ref(os),stock:resolve(v2,'linux/headed/repeat-0'),profile:targetPath(os,id),ceiling:ref(os,'headed',1),parent:parents[id]?targetPath(os,parents[id]!):undefined,set,out:resolve(root,'evidence',file)}) as Triple;
 summaries.push({os,id,set,parent:parents[id]??'stock Linux',result});
 rows.push(`| ${os} ${id} | ${set} | ${['layout','text','input','identity','pixels'].map(c=>[count(result.stock,c),count(result.profile,c),count(result.ceiling,c)].join(' · ')).join(' | ')} |`);
 }
}
const modes:unknown[]=[];
for(const os of ['windows','macos','linux']){
 const base=os==='linux'?resolve(v2,'linux'):resolve(v2,'references',os);
 const r=await compare({reference:resolve(base,'headless/repeat-0'),actual:resolve(base,'headed/repeat-0'),set:'all'});
 const h=await load(resolve(base,'headless/repeat-0')),g=await load(resolve(base,'headed/repeat-0'));
 const headlessUa=h.observations.find(o=>o.probe==='identity-user-agent')?.value,headedUa=g.observations.find(o=>o.probe==='identity-user-agent')?.value;
 modes.push({os,result:r,headlessUa,headedUa,identityValuesEqual:JSON.stringify(headlessUa)===JSON.stringify(headedUa),equal:r.mismatches.length===0&&JSON.stringify(headlessUa)===JSON.stringify(headedUa)});
}
await writeFile(resolve(root,'evidence/final-summary.json'),JSON.stringify({summaries,modes},null,2)+'\n',{flag:'wx'});
const lines=['# Font and capture experiments — Linux profiles','', 'All profile captures ran inside the same pinned Linux/amd64 Docker image. The Docker daemon is Linux/aarch64 on an Apple Silicon host; amd64 execution is emulated. No browser-profile capture ran as a macOS process. Genuine Windows/macOS references came from GitHub native OS runners.','', '## Measured counts','', 'Each cell is **stock Linux · profiled Linux · genuine real-vs-real ceiling**, passed/total. No overall score. The held-out partition contains fresh text/layout probes; input and identity there are 0/0 (not independently covered). Identity elsewhere is an eight-surface consistency gate, never the old fitted 24/24 identity score.','', '| Target / experiment | Set | Layout | Text | Input | Identity consistency | Screenshots (frozen cutoff) |','|---|---|---|---|---|---|---|',...rows,'', 'Every experiment’s JSON has mean/per-probe differing-pixel share and named expected/actual mismatches. `*-final-*` uses the actual declared cumulative parent (notably E4-slight versus E4-none); preliminary tuning reports are retained. These are dependent fixture observations, not OS similarity or bug-detection recall.','', '## Per-step mismatches',''];
for(const item of summaries){const x=item as {os:string;id:string;set:string;parent:string;result:Triple};const q=x.result;lines.push(`- **${x.os} ${x.id}, ${x.set}**, parent ${x.parent}: fixed ${q.changes.fixed.length}, remaining ${q.changes.remaining.length}, introduced ${q.changes.introduced.length}; mean differing pixels ${(100*q.profile.meanDifferentShare).toFixed(5)}%. [Named lists and pixel shares](evidence/${x.os}-${x.id}-final-${x.set}.json).`);}
lines.push('', '## Headless versus headed','');
for(const m of modes){const x=m as {os:string;equal:boolean;result:PairResult;identityValuesEqual:boolean};lines.push(`- ${x.os}: **${x.equal?'equal':'not equal'}**; layout ${count(x.result,'layout')}, text ${count(x.result,'text')}, input ${count(x.result,'input')}, screenshots ${count(x.result,'pixels')}; full user-agent values equal: ${x.identityValuesEqual}. [All observed differences](evidence/final-summary.json).`);}
lines.push('', 'Headed was chosen before held-out scoring. The frozen tolerances remain 1 CSS pixel for layout/text, exact line count/input, existing YIQ 0.1 and existing per-probe pixel cutoffs. Fresh probes have a strict one-pixel total allowance. Real-vs-real failures are retained rather than used to relax cutoffs.','', '## Evidence and reproducibility','', '- [Protocol](PROTOCOL.md), [checksum split](split.json), [runtime lock](runtime-lock.json), [image pin](image-id.txt), [decision freeze](decisions.json).','- [Font-file resolution](evidence/font-resolution-final.json), [image build](evidence/image-build-pinned-mirror.log), [image inspection](evidence/image-inspect.json), [reference provenance](evidence/reference-provenance.json).','- Genuine reference run: [46167401207](https://github.com/takoshonia/Breakpoint/actions/runs/46167401207); genuine default-family settings: [46167610253](https://github.com/takoshonia/Breakpoint/actions/runs/46167610253).','- Full raw run JSON/screenshots are under `sentra-fidelity/baselines/v2/`; the archive and commands below preserve them without font binaries.','');
await writeFile(resolve(root,'README-results.md'),lines.join('\n')+'\n',{flag:'wx'});
console.log(JSON.stringify({summaries:summaries.length,modes:modes.length,output:resolve(root,'README-results.md')}));
