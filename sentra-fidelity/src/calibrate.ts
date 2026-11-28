import { readdir,readFile,writeFile,mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { loadRun,CAPTURE_CONTRACT,root } from './common.js';
import { pixelComparison,THRESHOLDS } from './score.js';
import type { Calibration,Os } from './types.js';
export async function captureHash(path:string):Promise<string> {
 const run=await loadRun(path),hash=createHash('sha256');hash.update(await readFile(resolve(path,'run.json')));
 for(const o of run.observations){if(o.error)throw new Error(`Control probe error ${o.probe}: ${o.error}`);hash.update(o.probe);hash.update(await readFile(resolve(path,o.screenshot)));}return hash.digest('hex');
}
export async function calibrate(options:{references:string;out:string}):Promise<Calibration> {
 const result:Calibration={schema:1,captureContract:CAPTURE_CONTRACT,chromeMajor:0,suiteHash:'',method:'Per probe: largest different-pixel count across three genuine repeat pairs per OS + one physical pixel. Fourth repeats are held out as ceilings. No profile captures are read.',perceptualYiqThreshold:THRESHOLDS.perceptualYiqThreshold,noiseMarginPixels:1,controls:[],probes:{}};
 for(const os of ['linux','windows','macos'] as Os[]) {
  const artifact=resolve(options.references,'fidelity-'+os),baseRoot=resolve(artifact,'baselines',os),versions=(await readdir(baseRoot)).filter(v=>/^\d+(\.\d+){3}$/.test(v));
  if(versions.length!==1)throw new Error('Require exactly one baseline per OS artifact');
  const baseline=resolve(baseRoot,versions[0]!),real=await loadRun(baseline);
  if(real.mode!=='real'||real.profile!==null||real.hostOs!==os||real.captureContract!==CAPTURE_CONTRACT)throw new Error('Calibration requires genuine controls using current capture contract');
  if(result.chromeMajor && (result.chromeMajor!==real.chromeMajor||result.suiteHash!==real.suiteHash))throw new Error('Calibration controls differ in major/suite');
  result.chromeMajor=real.chromeMajor;result.suiteHash=real.suiteHash;
  for(let i=1;i<=3;i++) {
   const repeat=resolve(artifact,'runs','repeat-real-'+i),sample=await loadRun(repeat);
   if(sample.mode!=='real'||sample.profile!==null||sample.hostOs!==os||sample.chromeVersion!==real.chromeVersion||sample.suiteHash!==real.suiteHash||sample.captureContract!==CAPTURE_CONTRACT)throw new Error('Invalid calibration repeat');
   if(sample.observations.length!==real.observations.length)throw new Error('Calibration missing probes');
   result.controls.push({os,baseline,repeat,baselineHash:await captureHash(baseline),repeatHash:await captureHash(repeat)});
   for(const observation of real.observations) {
    const other=sample.observations.find(o=>o.probe===observation.probe);if(!other||observation.error||other.error)throw new Error('Calibration probe failed/missing');
    const a=PNG.sync.read(await readFile(resolve(baseline,observation.screenshot))),b=PNG.sync.read(await readFile(resolve(repeat,other.screenshot)));
    if(a.width!==b.width||a.height!==b.height)throw new Error('Control image size changed');
    const difference=pixelComparison(a,b),prior=result.probes[observation.probe];
    if(prior&&(prior.width!==a.width||prior.height!==a.height))throw new Error('Control dimensions vary across OSes');
    const noise=Math.max(prior?.maximumNoisePixels??0,difference.differentPixels);
    result.probes[observation.probe]={width:a.width,height:a.height,maximumNoisePixels:noise,allowedDifferentPixels:noise+1,samples:(prior?.samples??0)+1};
   }
  }
 }
 await mkdir(resolve(options.out,'..'),{recursive:true});const data=JSON.stringify(result,null,2)+'\n';await writeFile(options.out,data,{flag:'wx'});await writeFile(options.out+'.sha256',createHash('sha256').update(data).digest('hex')+'\n',{flag:'wx'});
 console.log(JSON.stringify({calibration:options.out,controls:result.controls.length,probes:Object.keys(result.probes).length,maximumNoisePixels:Math.max(...Object.values(result.probes).map(p=>p.maximumNoisePixels)),sha256:createHash('sha256').update(data).digest('hex')}));return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
 const source=process.argv[2],out=process.argv[3];if(!source||!out)throw new Error('Usage: tsx src/calibrate.ts REFERENCES_DIR OUTPUT.json');await calibrate({references:resolve(root,source),out:resolve(root,out)});
}
