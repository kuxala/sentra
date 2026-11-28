import { createServer } from 'node:http';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { arch, release, loadavg } from 'node:os';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright';
import type { Page, BrowserContext } from 'playwright';
import { chromeExecutable } from '../../src/run.js';
import { hostOs } from '../../src/common.js';
import { root, hash, verifyFreeze } from './freeze.js';
import { loadProfile, applyProfile } from './profile.js';
import { detect, observe } from './detector.js';
import { verify } from './oracle.js';
import type { Task, Seed, Pages, Attempt, Sample, RunMetadata } from './types.js';
const flag=(name:string):string|undefined=>{const i=process.argv.indexOf(name);return i<0?undefined:process.argv[i+1];};
const mode=flag('--mode')??'campaign';
if(!['campaign','ground-truth'].includes(mode))throw Error('Use --mode ground-truth|campaign');
const output=resolve(root,flag('--out')??`results/${hostOs()}-${mode}-${Date.now()}`);
const started=new Date().toISOString(),start=performance.now();
const freezeHash=await verifyFreeze();
const tasks=JSON.parse(await readFile(resolve(root,'fixtures/public.json'),'utf8')) as Task[];
const seeds=JSON.parse(await readFile(resolve(root,'fixtures/private.json'),'utf8')) as Seed[];
const pages=JSON.parse(await readFile(resolve(root,'fixtures/pages.json'),'utf8')) as Record<string,Pages>;
await mkdir(resolve(output,'..'),{recursive:true});await mkdir(output);await mkdir(resolve(output,'screenshots'));
const server=createServer((req,res)=>{const u=new URL(req.url??'/', 'http://localhost');const id=u.pathname.slice(1);const source=pages[id];if(!source){res.writeHead(404);res.end();return;}res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'none'; font-src 'none'"});res.end(u.searchParams.get('variant')==='repaired'?source.repaired:source.faulty);});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();if(!address||typeof address==='string')throw Error('Server address missing');const origin=`http://127.0.0.1:${address.port}`;
let infrastructureErrors=0;
let count=0,version='',executable='',startupMs=0,closeMs=0,fatalError:string|null=null;
const samples:Sample[]=[],telemetryErrors:string[]=[];const settings:unknown[]=[];
function sample(pid:number):void{
 try{if(process.platform==='win32')throw Error('Windows owned-process CPU/RSS sampler not implemented');
 const lines=execFileSync('ps',['-axo','pid=,ppid=,rss=,%cpu='],{encoding:'utf8',timeout:1500}).trim().split('\n');
 const rows=lines.map(l=>l.trim().split(/\s+/).map(Number));const owned=new Set([pid]);let changed=true;while(changed){changed=false;for(const [p,pp]of rows)if(p&&pp&&owned.has(pp)&&!owned.has(p)){owned.add(p);changed=true;}}
 const selected=rows.filter(r=>owned.has(r[0]!));samples.push({at:Date.now(),processes:selected.length,rssBytes:selected.reduce((s,r)=>s+r[2]!*1024,0),cpuPercent:selected.reduce((s,r)=>s+r[3]!,0)});
 }catch(e){const msg=String(e);if(!telemetryErrors.includes(msg))telemetryErrors.push(msg);}
}
interface ReplayOptions { page: Page; task: Task; modifier: string; log: unknown[] }
async function replay({page,task,modifier,log}:ReplayOptions):Promise<void>{
 for(const a of task.actions){const t=performance.now();const locator=a.target?page.locator(a.target):null;
 if(a.kind==='click')await locator!.click();if(a.kind==='double'){await locator!.click();await locator!.click({delay:0});}if(a.kind==='fill')await locator!.fill(a.value??'');if(a.kind==='press')await locator!.press((a.value??'').replace('PRIMARY',modifier));if(a.kind==='wait')await page.waitForTimeout(a.waitMs??0);
 log.push({action:a,at:Date.now(),elapsedMs:performance.now()-t});
 }
}
interface RouteOptions { context: BrowserContext }
async function routes({context}:RouteOptions):Promise<void>{let retries=0;await context.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin!==origin){await route.abort('blockedbyclient');return;}if(u.pathname.startsWith('/api/')){await new Promise(r=>setTimeout(r,150));const bad=u.pathname==='/api/retry'&&++retries===1;await route.fulfill({status:bad?503:200,contentType:'application/json',body:JSON.stringify({ok:!bad})});return;}await route.continue();});}
try{
 executable=await chromeExecutable();
 const orders=[['A','B','C-macos','C-windows'],['C-windows','C-macos','B','A'],['B','A','C-windows','C-macos']];
 for(let rep=1;rep<=3;rep++){
 const sorted=[...tasks].sort((a,b)=>hash('sentra-heldout-v1:'+rep+':'+a.id).localeCompare(hash('sentra-heldout-v1:'+rep+':'+b.id)));
 const arms=mode==='ground-truth'?['truth']:orders[rep-1]!;
 for(const arm of arms){
 if(arm==='A'&&!['windows','macos'].includes(hostOs()))continue;
 if(performance.now()-start>1800000)throw Error('Campaign budget exceeded');
 const blockStart=performance.now();const name=arm.startsWith('C-')?arm.slice(2):null;const profile=name?await loadProfile(name):null;
 const args=profile?.scrollbarStyle==='classic'?['--disable-features=OverlayScrollbar,FluentOverlayScrollbar']:profile?.scrollbarStyle==='overlay'?['--enable-features=OverlayScrollbar,FluentOverlayScrollbar']:[];
 const launchStart=performance.now();const bs=await chromium.launchServer({executablePath:executable,headless:true,args,timeout:15000});const browser=await chromium.connect(bs.wsEndpoint());startupMs+=performance.now()-launchStart;
 version=browser.version();const pid=bs.process().pid;if(!pid)throw Error('Missing owned browser PID');const timer=setInterval(()=>sample(pid),250);sample(pid);
 try{
 if(Number(version.split('.')[0])!==158)throw Error('Registered Chrome major 158 required; actual '+version);
 for(const task of sorted){
 if(performance.now()-blockStart>300000)throw Error('Block budget exceeded');const latest=samples.at(-1);if(latest&&(latest.rssBytes>2*1024**3||latest.cpuPercent>400))throw Error('Sampled resource ceiling exceeded');
 const variants=mode==='ground-truth'?['faulty','repaired']:['faulty'];
 for(const variant of variants){const caseStart=performance.now();let context:BrowserContext|undefined;const log:unknown[]=[];const image=`screenshots/${arm}-${rep}-${task.id}-${variant}.png`;
 const attempt:Attempt={id:task.id,repetition:rep,arm,variant,status:'ok',findings:[],screenshot:image,elapsedMs:0,resetMs:0,actions:log};
 try{
 context=await browser.newContext({viewport:profile?.viewport??{width:1280,height:900},deviceScaleFactor:profile?.deviceScaleFactor??1,hasTouch:profile?.touch??false});await routes({context});const page=await context.newPage();page.setDefaultTimeout(3000);page.setDefaultNavigationTimeout(3000);
 const target=profile?.targetOs??hostOs();if(profile)settings.push({arm,rep,id:task.id,applied:await applyProfile({page,context,profile,version})});
 attempt.resetMs=performance.now()-caseStart;
 await page.goto(`${origin}/${task.id}?variant=${variant}`,{waitUntil:'load'});await page.evaluate(async()=>{await document.fonts.ready;await new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));});
 await replay({page,task,modifier:profile?.modifierKey??(hostOs()==='macos'?'Meta':'Control'),log});
 // Deadline is an assertion observation; browser/action exceptions remain infrastructure outcomes.
 if(task.checks.length)await page.waitForFunction(({checks,targetOs})=>checks.every(c=>{const expected=c.expected==='TARGET_INSTALLER'?(targetOs==='windows'?'app.exe':targetOs==='linux'?'app.deb':'app.dmg'):c.expected;const el=document.querySelector(c.selector);return el?.textContent?.trim()===expected;}),{checks:task.checks,targetOs:target},{timeout:1200}).catch(e=>{if(!(e instanceof Error)||e.name!=='TimeoutError')throw e;log.push({assertionDeadline:true});});
 attempt.observation=await observe({page,task,target});
 if(mode==='ground-truth')attempt.oraclePassed=await verify({page,seed:seeds.find(s=>s.id===task.id)!,target});else attempt.findings=detect({observation:attempt.observation,task,target});
 await page.screenshot({path:resolve(output,image),animations:'disabled',caret:'hide'});
 if(performance.now()-caseStart>8000)throw Error('Task resource deadline exceeded');
 }catch(e){attempt.status='infrastructure-error';attempt.error=String(e);infrastructureErrors++;}finally{if(context)await context.close().catch(e=>log.push({cleanupError:String(e)}));}
 attempt.elapsedMs=performance.now()-caseStart;await appendFile(resolve(output,'attempts.jsonl'),JSON.stringify(attempt)+'\n');count++;
 }
 }
 }finally{clearInterval(timer);sample(pid);const closeStart=performance.now();await browser.close();await bs.close();closeMs+=performance.now()-closeStart;}
 console.log(JSON.stringify({mode,rep,arm,attempts:count}));
 }
 }
}catch(e){fatalError=String(e);console.error(fatalError);process.exitCode=1;}
finally{
 await new Promise<void>(r=>server.close(()=>r()));
 const metadata:RunMetadata={schema:1,id:output.split('/').at(-1)!,started,mode,hostOs:hostOs(),osRelease:release(),architecture:arch(),hardware:flag('--hardware')??'unknown',virtualization:flag('--virtualization')??'unknown; OS is native to this process, hypervisor not independently attested',chromeVersion:version,chromeMajor:Number(version.split('.')[0]),executable,freezeHash,detector:mode==='ground-truth'?'private-independent-oracle-v1':'scripted-task-detector-v1',settings,attempts:count,wallMs:performance.now()-start,startupMs,closeMs,samples,telemetryErrors,resourceUsage:process.resourceUsage(),hostLoad:loadavg(),maxConcurrency:1,apiUsage:{model:null,calls:0,inputTokens:0,outputTokens:0,usd:0,scope:'scripted detector only'},costs:{newRentalTransactionsUsd:0,newLicenceTransactionsUsd:0,existingHardwareAllocationUsd:null,licenceAllocationUsd:null,energyUsd:null,environmentBootMs:null,dependencyInstallMs:null,savings:null},fatalError};
 if(infrastructureErrors>0)process.exitCode=1;
 await writeFile(resolve(output,'run.json'),JSON.stringify(metadata,null,2)+'\n');console.log(JSON.stringify({output,attempts:count,wallMs:metadata.wallMs,fatalError}));
}
