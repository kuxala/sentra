import { createServer } from 'node:http';
import type { Browser,CDPSession } from 'playwright';
import type { Json } from '../../../src/types.js';
export interface IdentityOverride { userAgent:string; platform:string; userAgentMetadata:Record<string,unknown> }
interface WireMessage { id?:number; result?:Record<string,unknown>; error?:unknown; method?:string; params?:Record<string,unknown> }
interface Pending { resolve:(v:Record<string,unknown>)=>void; reject:(e:Error)=>void }
interface TargetRecord { type:string; url:string; applied:string[]; errors:string[] }
interface DeepControl { records:TargetRecord[]; close:()=>Promise<void> }
interface Endpoint { send:(method:string,params:Record<string,unknown>)=>Promise<Record<string,unknown>>; event:(method:string,params:Record<string,unknown>)=>void }
interface DeepOptions {browser:Browser;override:IdentityOverride;commandLine:string[]}
export async function deepIdentity({override,commandLine}:DeepOptions):Promise<DeepControl>{
 const dir=commandLine.find(a=>a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);if(!dir)throw Error('No owned Chrome user-data directory');
 const {readFile}=await import('node:fs/promises');const [port,path]=String(await readFile(dir+'/DevToolsActivePort')).trim().split('\n');if(!port||!path)throw Error('Missing owned Chrome debug endpoint');
 const socket=new WebSocket('ws://127.0.0.1:'+port+path);await new Promise<void>((resolve,reject)=>{socket.addEventListener('open',()=>resolve(),{once:true});socket.addEventListener('error',()=>reject(Error('Owned CDP socket failed')),{once:true});});
 let next=0;const pending=new Map<number,Pending>();const records:TargetRecord[]=[];
 async function send(options:{method:string;params:Record<string,unknown>;sessionId?:string}):Promise<Record<string,unknown>>{const id=++next;const result=new Promise<Record<string,unknown>>((resolve,reject)=>{pending.set(id,{resolve,reject});setTimeout(()=>{if(pending.delete(id))reject(Error('CDP timeout '+options.method));},3000).unref();});socket.send(JSON.stringify({id,...options}));return result;}
 socket.addEventListener('message',event=>{const message=JSON.parse(String(event.data)) as WireMessage;if(message.id){const wait=pending.get(message.id);if(wait){pending.delete(message.id);if(message.error)wait.reject(Error(JSON.stringify(message.error)));else wait.resolve(message.result??{});}return;}
 if(message.method==='Target.attachedToTarget'){const p=message.params!;const sessionId=String(p.sessionId),info=p.targetInfo as {type:string;url:string};const record:TargetRecord={type:info.type,url:info.url,applied:[],errors:[]};records.push(record);
 void(async()=>{try{try{await send({sessionId,method:'Emulation.setUserAgentOverride',params:override as unknown as Record<string,unknown>});record.applied.push('Emulation');}catch(e){record.errors.push(String(e));try{await send({sessionId,method:'Network.setUserAgentOverride',params:override as unknown as Record<string,unknown>});record.applied.push('Network');}catch(f){record.errors.push(String(f));}}
 try{await send({sessionId,method:'Target.setAutoAttach',params:{autoAttach:true,waitForDebuggerOnStart:true,flatten:true}});}catch(e){record.errors.push('Nested attach '+String(e));}
 }finally{await send({sessionId,method:'Runtime.runIfWaitingForDebugger',params:{}}).catch(e=>record.errors.push(String(e)));}})();
 }});
 await send({method:'Target.setAutoAttach',params:{autoAttach:true,waitForDebuggerOnStart:true,flatten:true}});
 return {records,close:async()=>{await send({method:'Target.setAutoAttach',params:{autoAttach:false,waitForDebuggerOnStart:false,flatten:true}});socket.close();}};
}

const read=`(async()=>{const n=navigator;let hints=null;if(n.userAgentData)hints=await n.userAgentData.getHighEntropyValues(['platform','platformVersion','architecture','bitness','model','mobile','wow64','fullVersionList']);return {userAgent:n.userAgent,platform:n.platform,hints};})()`;
interface GateOptions { browser:Browser; expected:IdentityOverride|null; deep:boolean; alreadyControlled?:boolean }
export async function preflight({browser,expected,deep,alreadyControlled}:GateOptions):Promise<unknown>{
 const server=createServer((req,res)=>{res.setHeader('Cache-Control','no-store');const path=(req.url??'').split('?')[0];if(path==='/worker.js'||path==='/shared.js'||path==='/service.js'){res.setHeader('Content-Type','text/javascript');res.end(path==='/worker.js'?`onmessage=async()=>postMessage(await ${read})`:path==='/shared.js'?`onconnect=e=>{const p=e.ports[0];p.onmessage=async()=>p.postMessage(await ${read});p.start();}`:`oninstall=e=>self.skipWaiting();onactivate=e=>e.waitUntil(clients.claim());onmessage=async e=>e.ports[0].postMessage(await ${read});`);return;}res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Identity preflight</title><body>Identity surface</body>');});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();if(!address||typeof address==='string')throw Error('Identity server port');const origin=`http://127.0.0.1:${address.port}`,cross=`http://localhost:${address.port}`;
 const controller=deep&&expected&&!alreadyControlled?await deepIdentity({browser,override:expected,commandLine:[]}):null;
 const contexts=[];const surfaces:Record<string,Json>={};const errors:string[]=[];
 try{
 const context=await browser.newContext({viewport:{width:1280,height:900}});contexts.push(context);const page=await context.newPage();page.setDefaultTimeout(5000);await page.goto(origin);
 // Earlier steps intentionally control a page only; this exposes their missing surfaces.
 if(expected&&!deep){const cdp=await context.newCDPSession(page);await cdp.send('Emulation.setUserAgentOverride',expected as never);await page.reload();}
 surfaces.page=await page.evaluate(read) as Json;
 await page.evaluate(({origin,cross})=>{for(const [id,url]of [['same',origin],['cross',cross]]){const f=document.createElement('iframe');f.id=id!;f.src=url!;document.body.append(f);}},{origin,cross});
 for(const id of ['same','cross']){const frame=page.frameLocator('#'+id);await frame.locator('body').waitFor();const handle=await page.locator('#'+id).elementHandle();const f=await handle!.contentFrame();if(!f)throw Error('Missing identity frame '+id);surfaces[id+'OriginFrame']=await f.evaluate(read) as Json;}
 const popupPromise=context.waitForEvent('page');await page.evaluate("window.open('/popup','_blank')");const popup=await popupPromise;await popup.waitForLoadState();surfaces.popup=await popup.evaluate(read) as Json;
 surfaces.dedicatedWorker=await page.evaluate(`new Promise((resolve,reject)=>{const w=new Worker('/worker.js');w.onmessage=e=>{resolve(e.data);w.terminate();};w.onerror=e=>reject(Error(e.message));w.postMessage('read');setTimeout(()=>reject(Error('worker timeout')),5000)})`) as Json;
 surfaces.sharedWorker=await page.evaluate(`new Promise((resolve,reject)=>{const w=new SharedWorker('/shared.js');w.port.onmessage=e=>{resolve(e.data);w.port.close();};w.port.start();w.port.postMessage('read');setTimeout(()=>reject(Error('shared timeout')),5000)})`) as Json;
 surfaces.serviceWorker=await page.evaluate(`(async()=>{await navigator.serviceWorker.register('/service.js');await navigator.serviceWorker.ready;return await new Promise((resolve,reject)=>{const c=new MessageChannel();c.port1.onmessage=e=>resolve(e.data);navigator.serviceWorker.ready.then(r=>r.active.postMessage('read',[c.port2]));setTimeout(()=>reject(Error('service timeout')),5000)});})()`) as Json;
 const second=await browser.newContext();contexts.push(second);const p2=await second.newPage();await p2.goto(origin);surfaces.secondContext=await p2.evaluate(read) as Json;
 }catch(e){errors.push(String(e));}finally{for(const c of contexts)await c.close();await controller?.close();await new Promise<void>(r=>server.close(()=>r()));}
 const expectedSimple=expected?{userAgent:expected.userAgent,platform:expected.platform,hints:expected.userAgentMetadata}:null;
 const checks=Object.entries(surfaces).map(([surface,value])=>{if(!value||typeof value!=='object')return {surface,passed:false,mismatches:['surface unreadable'],actual:value};const actual=value as {userAgent:string;platform:string;hints:Record<string,Json>|null};const want=expectedSimple??surfaces.page as unknown as typeof expectedSimple;const mismatches:string[]=[];if(want){if(actual.userAgent!==want.userAgent)mismatches.push('userAgent');if(actual.platform!==want.platform)mismatches.push('platform');for(const key of ['platform','platformVersion','architecture','bitness','mobile','model','wow64'])if(JSON.stringify(actual.hints?.[key])!==JSON.stringify(want.hints?.[key]))mismatches.push('hints.'+key);}return {surface,passed:mismatches.length===0,mismatches,actual:value};});
 return {passed:errors.length===0&&checks.length===8&&checks.every(c=>c.passed),passedCount:checks.filter(c=>c.passed).length,total:8,checks,errors,attachedTargets:controller?.records??[],method:deep?'paused recursive CDP auto-attach, Emulation with Network fallback':'page-only override control; no JavaScript identity patches'};
}
