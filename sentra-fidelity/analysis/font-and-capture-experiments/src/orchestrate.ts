import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { root,load,compare,experiment } from './compare.js';
const project=resolve(root,'../..');
const campaignRoot=process.env.SENTRA_CAMPAIGN_DIR?resolve(process.env.SENTRA_CAMPAIGN_DIR):root;await mkdir(campaignRoot,{recursive:true});
const v2=process.env.SENTRA_V2_ROOT?resolve(process.env.SENTRA_V2_ROOT):resolve(project,'baselines/v2');await mkdir(v2,{recursive:true});
const image=execFileSync('docker',['image','inspect','sentra-fidelity:v2','--format','{{.Id}}'],{encoding:'utf8'}).trim();
const lock=JSON.parse(await readFile(process.env.SENTRA_RUNTIME_LOCK??resolve(root,'runtime-lock.json'),'utf8')) as {image:string;files:Record<string,string>};if(image!==lock.image)throw Error('Pinned image mismatch');for(const [file,expected]of Object.entries(lock.files))if(createHash('sha256').update(await readFile(resolve(root,file))).digest('hex')!==expected)throw Error('Frozen runtime input changed '+file);
const phase=process.argv[2];if(!phase)throw Error('Choose e0,controls,windows,macos,identity,report');
interface CommandOptions { args:string[]; fontconfig?:string; families?:Record<string,string>; headed?:boolean; log:string }
async function command({args,fontconfig='base',families,headed,log}:CommandOptions):Promise<boolean>{
 const argv=['run','--rm','--platform','linux/amd64','--shm-size=1g','-e','SENTRA_IMAGE_ID='+image,'-e','FONTCONFIG_FILE=/work/analysis/font-and-capture-experiments/config/'+fontconfig+'.conf','-v',root+':/work/analysis/font-and-capture-experiments','-v',v2+':/work/baselines/v2'];if(families)argv.push('-e','SENTRA_FONT_FAMILIES='+JSON.stringify(families));argv.push(image);if(headed)argv.push('sh','/work/analysis/font-and-capture-experiments/build-tools/xvfb-ready');argv.push(...args);
 await mkdir(resolve(campaignRoot,'evidence'),{recursive:true});let status='success',output='';try{output=execFileSync('docker',argv,{cwd:project,encoding:'utf8',timeout:600000,stdio:['ignore','pipe','pipe']});}catch(e){status='failed';const error=e as {stdout?:Buffer|string;stderr?:Buffer|string;message?:string};output=String(error.stdout??'')+'\n'+String(error.stderr??'')+'\n'+String(error.message??e);}
 await writeFile(resolve(campaignRoot,'evidence',log),JSON.stringify({at:new Date().toISOString(),image,argv,status,output},null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({phase,log,status}));return status==='success';
}
const capture='analysis/font-and-capture-experiments/src/capture.ts';
const output=(target:string,id:string):string=>'/work/baselines/v2/experiments/'+target+'/'+id;
const path=(target:string,id:string):string=>resolve(v2,'experiments',target,id);
const ref=(target:string,repeat=0):string=>resolve(v2,'references',target,'headed','repeat-'+repeat);
const containerRef=(target:string):string=>'/work/baselines/v2/references/'+target+'/headed/repeat-0';
interface CaptureOptions {target:string;id:string;config:string;families?:Record<string,string>;commands?:boolean}
async function captureProfile(o:CaptureOptions):Promise<boolean>{return command({args:['node','--import','tsx',capture,'--profile',o.target,'--baseline',containerRef(o.target),'--headed','--out',output(o.target,o.id),'--experiment',o.id,...(o.commands?['--commands']:[])],fontconfig:o.config,families:o.families,headed:true,log:o.target+'-'+o.id+'.json'});}
async function score(target:string,id:string,parent?:string):Promise<unknown>{return experiment({reference:ref(target),stock:resolve(v2,'linux/headed/repeat-0'),profile:path(target,id),ceiling:ref(target,1),parent:parent?path(target,parent):undefined,set:'tuning',out:resolve(campaignRoot,'evidence',target+'-'+id+'-tuning.json')});}
interface Selection {id:string;config:string;families?:Record<string,string>;commands?:boolean}
if(phase==='e0'){
 const base='/work/baselines/v2/E0/';
 await command({args:['node','--import','tsx','src/run.ts','--real','--out',base+'stock'],log:'E0-stock.json'});
 for(const target of ['windows','macos']){
 const reference=`reference-baselines/${target}/158.0.8127.89`;
 await command({args:['node','--import','tsx','src/run.ts','--profile',target,'--baseline',reference,'--out',base+target],log:'E0-'+target+'.json'});
 await command({args:['node','--import','tsx','src/score.ts','--run',base+target,'--baseline',reference,'--unprofiled',base+'stock','--ceiling',`reference-ceilings/${target}/158.0.8127.89`,'--out',base+'score-'+target,'--calibration','calibration.json'],log:'E0-score-'+target+'.json'});
 }
}
if(phase==='controls'){
 for(const headed of [false,true])for(let repeat=0;repeat<3;repeat++)await command({args:['node','--import','tsx',capture,'--real','--out',`/work/baselines/v2/linux/${headed?'headed':'headless'}/repeat-${repeat}`,'--experiment','E1',...(headed?['--headed']:[])],headed,log:`E1-linux-${headed?'headed':'headless'}-${repeat}.json`});
}
if(phase==='windows'){
 for(const [id,config]of [['E1','base'],['E2','core']]as const){if(!await captureProfile({target:'windows',id,config}))throw Error('Capture failed '+id);await score('windows',id,id==='E2'?'E1':undefined);}
 const native=await load(ref('windows'));const setting=JSON.parse(await readFile(resolve(v2,'references','windows','settings.json'),'utf8')) as {fontPreferences:unknown};const prefs=setting.fontPreferences as {key:string;value:unknown}[];const families:Record<string,string>={};if(Array.isArray(prefs))for(const family of ['standard','serif','sansserif','fixed']){const p=prefs.find(p=>p.key.includes('fonts.'+family+'.Zyyy')||p.key==='webkit.webprefs.'+({standard:'standard_font_family',serif:'serif_font_family',sansserif:'sansserif_font_family',fixed:'fixed_font_family'}[family]));if(p&&typeof p.value==='string')families[family==='sansserif'?'sansSerif':family]=p.value;}
 let parent='E2';if(Object.keys(families).length===4){if(!await captureProfile({target:'windows',id:'E3',config:'core',families}))throw Error('E3 failed');await score('windows','E3','E2');parent='E3';}else await writeFile(resolve(campaignRoot,'evidence/E3-blocked.json'),JSON.stringify({reason:'Actual Windows font defaults unavailable; no inferred defaults substituted',observed:setting.fontPreferences,parsed:families},null,2)+'\n',{flag:'wx'});
 const candidates:Selection[]=[];for(const config of ['none','slight']){const id='E4-'+config;if(!await captureProfile({target:'windows',id,config,families:Object.keys(families).length===4?families:undefined}))throw Error(id+' failed');await score('windows',id,config==='slight'?'E4-none':parent);candidates.push({id,config,...(Object.keys(families).length===4?{families}:{})});}
 const ranked=[];for(const selection of candidates)ranked.push({selection,result:await compare({reference:ref('windows'),actual:path('windows',selection.id),set:'tuning'})});ranked.sort((a,b)=>b.result.categories.text!.passed-a.result.categories.text!.passed||b.result.categories.layout!.passed-a.result.categories.layout!.passed||a.result.meanDifferentShare-b.result.meanDifferentShare||a.selection.id.localeCompare(b.selection.id));await writeFile(resolve(campaignRoot,'windows-selection.json'),JSON.stringify({selected:ranked[0]!.selection,parent,tuningOnly:true,ranked},null,2)+'\n',{flag:'wx'});
}
if(phase==='macos'){
 let parent:string|undefined;for(const [id,commands,config]of [['E1',false,'base'],['E5',false,'base'],['E6',true,'base'],['E7',true,'clones']]as const){if(!await captureProfile({target:'macos',id,commands,config}))throw Error(id+' failed');await score('macos',id,parent);parent=id;}
 await writeFile(resolve(campaignRoot,'macos-selection.json'),JSON.stringify({selected:{id:'E7',config:'clones',commands:true},tuningOnly:true},null,2)+'\n',{flag:'wx'});
}
if(phase==='identity'){
 for(const target of ['windows','macos']){const selection=JSON.parse(await readFile(resolve(campaignRoot,target+'-selection.json'),'utf8'))as {selected:Selection};const s=selection.selected;const success=await captureProfile({target,id:'E8-'+target,config:s.config,families:s.families,commands:s.commands});if(success)await score(target,'E8-'+target,s.id);}
 const decisions={at:new Date().toISOString(),image,mode:'headed chosen before scores; no held-out used for mode selection',windows:JSON.parse(await readFile(resolve(campaignRoot,'windows-selection.json'),'utf8'))as unknown,macos:JSON.parse(await readFile(resolve(campaignRoot,'macos-selection.json'),'utf8'))as unknown,splitHash:(await readFile(resolve(root,'split.json.sha256'),'utf8')).trim(),tuningComplete:true,noFurtherTuning:true};const bytes=JSON.stringify(decisions,null,2)+'\n';await writeFile(resolve(campaignRoot,'decisions.json'),bytes,{flag:'wx'});await writeFile(resolve(campaignRoot,'decisions.json.sha256'),createHash('sha256').update(bytes).digest('hex')+'\n',{flag:'wx'});
}
if(phase==='report'){
 const bytes=await readFile(resolve(campaignRoot,'decisions.json'));if(createHash('sha256').update(bytes).digest('hex')!==(await readFile(resolve(campaignRoot,'decisions.json.sha256'),'utf8')).trim())throw Error('Decision freeze changed');
 for(const target of ['windows','macos'])for(const id of target==='windows'?['E1','E2','E3','E4-none','E4-slight','E8-windows']:['E1','E5','E6','E7','E8-macos']){try{await experiment({reference:ref(target),stock:resolve(v2,'linux/headed/repeat-0'),profile:path(target,id),ceiling:ref(target,1),parent:id==='E2'?path(target,'E1'):id==='E3'?path(target,'E2'):id==='E4-none'?path(target,JSON.parse(await readFile(resolve(campaignRoot,'windows-selection.json'),'utf8')).parent):id==='E4-slight'?path(target,'E4-none'):id==='E5'?path(target,'E1'):id==='E6'?path(target,'E5'):id==='E7'?path(target,'E6'):id.startsWith('E8')?path(target,JSON.parse(await readFile(resolve(campaignRoot,target+'-selection.json'),'utf8')).selected.id):undefined,set:'heldOut',out:resolve(campaignRoot,'evidence',target+'-'+id+'-heldOut.json')});}catch(e){console.log('Unexecuted/blocked held-out '+target+'/'+id+': '+String(e));}}
}
