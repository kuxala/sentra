import { readdir,mkdir,cp,access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { root,loadRun } from './common.js';
const source=process.argv[2];if(!source)throw new Error('Usage: tsx src/import-baselines.ts ARTIFACT_BASELINES_DIRECTORY');
for(const os of ['linux','windows','macos']) {
 const sourceOs=resolve(source,os);
 for(const version of await readdir(sourceOs).catch(()=>[])) {
  if(!/^\d+(\.\d+){3}$/.test(version))continue;
  const from=resolve(sourceOs,version),run=await loadRun(from);
  if(run.mode!=='real'||run.hostOs!==os||run.chromeVersion!==version)throw new Error('Invalid genuine baseline metadata: '+from);
  const target=resolve(root,'baselines',os,version);
  let exists=false;try{await access(target);exists=true;}catch{/* New baseline path. */}
  if(exists)throw new Error(`Refusing to overwrite baseline ${target}. Compare explicitly with the artifact path instead.`);
  await mkdir(resolve(target,'..'),{recursive:true});await cp(from,target,{recursive:true,errorOnExist:true,force:false});console.log('Imported '+target);
 }
}
