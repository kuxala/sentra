import { execFileSync } from 'node:child_process';
import { readFile,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
const root=resolve(import.meta.dirname,'..'),project=resolve(root,'../..'),v2=process.env.SENTRA_V2_ROOT??resolve(project,'baselines/v2');
const variant=process.argv[2]??'E8b';
const lock=JSON.parse(await readFile(resolve(root,variant==='E8b'?'runtime-lock-e8b.json':['E8f','E8r'].includes(variant)?'runtime-lock-supplement-final.json':'runtime-lock-supplement.json'),'utf8')) as {image:string;files:Record<string,string>};
for(const [file,hash]of Object.entries(lock.files))if(createHash('sha256').update(await readFile(resolve(root,file))).digest('hex')!==hash)throw Error('E8b frozen input changed '+file);
for(const target of ['windows','macos']){
 const selection=JSON.parse(await readFile(resolve(root,target==='macos'&&['E8f','E8r'].includes(variant)?'macos-selection-valid.json':target+'-selection.json'),'utf8')) as {selected:{config:string;families?:Record<string,string>;commands?:boolean}};const s=selection.selected;
 const argv=['run','--rm','--platform','linux/amd64','--shm-size=1g','-e','SENTRA_IMAGE_ID='+lock.image,'-e','SENTRA_WORKER_IDENTITY_SHIM=1','-e','FONTCONFIG_FILE=/work/analysis/font-and-capture-experiments/config/'+s.config+'.conf','-v',root+':/work/analysis/font-and-capture-experiments','-v',v2+':/work/baselines/v2'];if(variant==='E8r')argv.push('-e','SENTRA_HEADER_REFERENCE=/work/baselines/v2/extended-references/'+target+'.json');if(variant!=='E8b')argv.push('-e','SENTRA_SW_RESUME_EARLY=1');if(['E8d','E8e','E8f'].includes(variant))argv.push('-e','SENTRA_WORKER_HEADERS=1');if(['E8e','E8f'].includes(variant))argv.push('-e','SENTRA_SHARED_FETCH=1');if(variant==='E8f')argv.push('-e','SENTRA_BROWSER_FETCH=1');if(s.families)argv.push('-e','SENTRA_FONT_FAMILIES='+JSON.stringify(s.families));argv.push(lock.image,'sh','/work/analysis/font-and-capture-experiments/build-tools/xvfb-ready','node','--import','tsx','analysis/font-and-capture-experiments/src/capture.ts','--profile',target,'--baseline','/work/baselines/v2/references/'+target+'/headed/repeat-0','--headed','--experiment',variant+'-'+target,'--out','/work/baselines/v2/experiments/'+target+'/'+variant+'-'+target);if(s.commands)argv.push('--commands');
 let output='',status='success';try{output=execFileSync('docker',argv,{cwd:project,encoding:'utf8',timeout:600000});}catch(e){status='failed';const err=e as {stdout?:Buffer|string;stderr?:Buffer|string};output=String(err.stdout??'')+'\n'+String(err.stderr??'')+'\n'+String(e);}
 await writeFile(resolve(root,'evidence',target+'-'+variant+'-command.json'),JSON.stringify({argv,status,output},null,2)+'\n',{flag:'wx'});console.log({target,status});
}
