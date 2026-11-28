import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import {createHash} from 'node:crypto';
import {CAPTURE_CONTRACT} from './common.js';
import { score,pixelComparison } from './score.js';
import type { Run } from './types.js';
const temp=await mkdtemp(resolve(tmpdir(),'fidelity-contract-'));
try {
 const a=new PNG({width:20,height:20});a.data.fill(255);const b=PNG.sync.read(PNG.sync.write(a));
 assert.equal(pixelComparison(a,b).differentShare,0);
 b.data.fill(0);assert.equal(pixelComparison(a,b).passed,false);
 const calibrationPath=resolve(temp,'calibration.json');const calibration=JSON.stringify({schema:1,captureContract:CAPTURE_CONTRACT,chromeMajor:100,suiteHash:'fixture',perceptualYiqThreshold:.1,controls:[],probes:{'identity-fixture':{width:20,height:20,maximumNoisePixels:0,allowedDifferentPixels:1,samples:9}}});await writeFile(calibrationPath,calibration);await writeFile(calibrationPath+'.sha256',createHash('sha256').update(calibration).digest('hex'));
 const paths=['baseline','actual'].map(p=>resolve(temp,p));
 const run:Run={schema:1,captureContract:CAPTURE_CONTRACT,id:'synthetic-contract-fixture',capturedAt:'2026-01-01',mode:'real',hostOs:'linux',osRelease:'synthetic',architecture:'x64',chromeVersion:'100.0.0.0',chromeMajor:100,executable:'synthetic',headless:true,viewport:{width:20,height:20},deviceScaleFactor:1,suiteHash:'fixture',harnessHash:'fixture',suiteRevision:'fixture',profile:null,baselineSource:null,applied:[],limitations:[],observations:[{probe:'identity-fixture',category:'identity',value:{platform:'Linux'},boxes:[{key:'body',tag:'body',box:{x:0,y:0,width:20,height:20}}],screenshot:'shot.png'}]};
 for(const path of paths){await mkdir(path);await writeFile(resolve(path,'run.json'),JSON.stringify(run));await writeFile(resolve(path,'shot.png'),PNG.sync.write(a));}
 const before=await readFile(resolve(paths[0]!,'run.json'),'utf8');
 const equal=await score({calibrationPath,baseline:paths[0]!,actual:paths[1]!,out:resolve(temp,'equal')});assert(Object.values(equal.categories).filter(c=>c.total).every(c=>c.score===100));
 const changed:Run=structuredClone(run);changed.observations[0]!.value={platform:'Windows'};changed.observations[0]!.boxes[0]!.box.width=22;
 await writeFile(resolve(paths[1]!,'run.json'),JSON.stringify(changed));
 const mismatch=await score({calibrationPath,baseline:paths[0]!,actual:paths[1]!,out:resolve(temp,'different')});assert.equal(mismatch.categories.identity!.score,0);assert.equal(mismatch.categories.layout!.score,0);
 changed.chromeMajor=101;await writeFile(resolve(paths[1]!,'run.json'),JSON.stringify(changed));await assert.rejects(()=>score({calibrationPath,baseline:paths[0]!,actual:paths[1]!,out:resolve(temp,'wrong-major')}),/major mismatch/);
 changed.chromeMajor=100;changed.suiteHash='other';await writeFile(resolve(paths[1]!,'run.json'),JSON.stringify(changed));await assert.rejects(()=>score({calibrationPath,baseline:paths[0]!,actual:paths[1]!,out:resolve(temp,'wrong-suite')}),/hashes differ/);
 assert.equal(await readFile(resolve(paths[0]!,'run.json'),'utf8'),before);
 console.log('Scorer contract checks passed: identity/geometry negative controls, pixels, version/suite guards, baseline immutability.');
}finally{await rm(temp,{recursive:true,force:true});}
