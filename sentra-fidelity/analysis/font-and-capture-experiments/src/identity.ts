import { createServer } from 'node:http';
import type { Browser,CDPSession } from 'playwright';
import type { Json } from '../../../src/types.js';
export interface IdentityOverride { userAgent:string; platform:string; userAgentMetadata:Record<string,unknown> }
interface WireMessage { id?:number; result?:Record<string,unknown>; error?:unknown; method?:string; params?:Record<string,unknown> }
interface Pending { resolve:(v:Record<string,unknown>)=>void; reject:(e:Error)=>void }
interface TargetRecord { type:string; url:string; applied:string[]; errors:string[] }
interface DeepControl { records:TargetRecord[]; close:()=>Promise<void> }
interface Endpoint { send:(method:string,params:Record<string,unknown>)=>Promise<Record<string,unknown>>; event:(method:string,params:Record<string,unknown>)=>void }
export async function deepIdentity(browser:Browser,override:IdentityOverride):Promise<DeepControl>{
 const root=await browser.newBrowserCDPSession();const records:TargetRecord[]=[];let next=0;
 function endpoint(send:Endpoint['send']):Endpoint{
 const children=new Map<string,Endpoint>();
 const self:Endpoint={send,event(method,params){
 if(method==='Target.receivedMessageFromTarget'){const child=children.get(String(params.sessionId));child?.event('wire',JSON.parse(String(params.message)) as Record<string,unknown>);}
 if(method==='Target.attachedToTarget'){
 const id=String(params.sessionId);const info=params.targetInfo as {type:string;url:string};const record:TargetRecord={type:info.type,url:info.url,applied:[],errors:[]};records.push(record);const pending=new Map<number,Pending>();
 const child=endpoint(async(m,p)=>{const requestId=++next;const response=new Promise<Record<string,unknown>>((resolve,reject)=>{pending.set(requestId,{resolve,reject});setTimeout(()=>{if(pending.delete(requestId))reject(Error('CDP timeout '+m));},3000).unref();});await self.send('Target.sendMessageToTarget',{sessionId:id,message:JSON.stringify({id:requestId,method:m,params:p})});return response;});
 const route=child.event;child.event=(m,p)=>{if(m!=='wire'){route(m,p);return;}const message=p as WireMessage;if(message.id){const wait=pending.get(message.id);if(wait){pending.delete(message.id);if(message.error)wait.reject(Error(JSON.stringify(message.error)));else wait.resolve(message.result??{});}}else if(message.method)route(message.method,message.params??{});};children.set(id,child);
 void (async()=>{try{
 try{await child.send('Emulation.setUserAgentOverride',override as unknown as Record<string,unknown>);record.applied.push('Emulation');}catch(e){record.errors.push(String(e));try{await child.send('Network.setUserAgentOverride',override as unknown as Record<string,unknown>);record.applied.push('Network');}catch(f){record.errors.push(String(f));}}
 try{await child.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:false});}catch(e){record.errors.push('nested attach '+String(e));}
 }finally{await child.send('Runtime.runIfWaitingForDebugger',{}).catch(e=>record.errors.push(String(e)));}})();
 }
 }};return self;
 }
 const bridge=endpoint((method,params)=>root.send(method as Parameters<CDPSession['send']>[0],params as never) as Promise<Record<string,unknown>>);
 root.on('Target.attachedToTarget',p=>bridge.event('Target.attachedToTarget',p as unknown as Record<string,unknown>));root.on('Target.receivedMessageFromTarget',p=>bridge.event('Target.receivedMessageFromTarget',p as unknown as Record<string,unknown>));
 await root.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:false});
 return {records,close:async()=>{await root.send('Target.setAutoAttach',{autoAttach:false,waitForDebuggerOnStart:false,flatten:false});await root.detach();}};
}
const read=`(async()=>{const n=navigator;let hints=null;if(n.userAgentData)hints=await n.userAgentData.getHighEntropyValues(['platform','platformVersion','architecture','bitness','model','mobile','wow64','fullVersionList']);return {userAgent:n.userAgent,platform:n.platform,hints};})()`;
interface GateOptions { browser:Browser; expected:IdentityOverride|null; deep:boolean; alreadyControlled?:boolean }
export async function preflight({browser,expected,deep,alreadyControlled}:GateOptions):Promise<unknown>{
 const server=createServer((req,res)=>{res.setHeader('Cache-Control','no-store');const path=(req.url??'').split('?')[0];if(path==='/worker.js'||path==='/shared.js'||path==='/service.js'){res.setHeader('Content-Type','text/javascript');res.end(path==='/worker.js'?`onmessage=async()=>postMessage(await ${read})`:path==='/shared.js'?`onconnect=e=>{const p=e.ports[0];p.onmessage=async()=>p.postMessage(await ${read});p.start();}`:`oninstall=e=>self.skipWaiting();onactivate=e=>e.waitUntil(clients.claim());onmessage=async e=>e.ports[0].postMessage(await ${read});`);return;}res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Identity preflight</title><body>Identity surface</body>');});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();if(!address||typeof address==='string')throw Error('Identity server port');const origin=`http://127.0.0.1:${address.port}`,cross=`http://localhost:${address.port}`;
 const controller=deep&&expected&&!alreadyControlled?await deepIdentity(browser,expected):null;
 const contexts=[];const surfaces:Record<string,Json>={};const errors:string[]=[];
 try{
 const context=await browser.newContext({viewport:{width:1280,height:900}});contexts.push(context);const page=await context.newPage();page.setDefaultTimeout(5000);await page.goto(origin);
 // Earlier steps intentionally control a page only; this exposes their missing surfaces.
 if(expected&&!deep){const cdp=await context.newCDPSession(page);await cdp.send('Emulation.setUserAgentOverride',expected as never);await page.reload();}
 surfaces.page=await page.evaluate(read) as Json;
 await page.evaluate(({origin,cross})=>{for(const [id,url]of [['same',origin],['cross',cross]]){const f=document.createElement('iframe');f.id=id!;f.src=url!;document.body.append(f);}},{origin,cross});
 for(const id of ['same','cross']){const frame=page.frameLocator('#'+id);await frame.locator('body').waitFor();const f=await page.locator('#'+id).contentFrame();surfaces[id+'OriginFrame']=await f.locator('body').evaluate('async()=>'+read) as Json;}
 const popupPromise=context.waitForEvent('page');await page.evaluate("window.open('/popup','_blank')");const popup=await popupPromise;await popup.waitForLoadState();surfaces.popup=await popup.evaluate(read) as Json;
 surfaces.dedicatedWorker=await page.evaluate(`new Promise((resolve,reject)=>{const w=new Worker('/worker.js');w.onmessage=e=>{resolve(e.data);w.terminate();};w.onerror=e=>reject(Error(e.message));w.postMessage('read');setTimeout(()=>reject(Error('worker timeout')),5000)})`) as Json;
 surfaces.sharedWorker=await page.evaluate(`new Promise((resolve,reject)=>{const w=new SharedWorker('/shared.js');w.port.onmessage=e=>{resolve(e.data);w.port.close();};w.port.start();w.port.postMessage('read');setTimeout(()=>reject(Error('shared timeout')),5000)})`) as Json;
 surfaces.serviceWorker=await page.evaluate(`(async()=>{await navigator.serviceWorker.register('/service.js');await navigator.serviceWorker.ready;return await new Promise((resolve,reject)=>{const c=new MessageChannel();c.port1.onmessage=e=>resolve(e.data);navigator.serviceWorker.ready.then(r=>r.active.postMessage('read',[c.port2]));setTimeout(()=>reject(Error('service timeout')),5000)});})()`) as Json;
 const second=await browser.newContext();contexts.push(second);const p2=await second.newPage();await p2.goto(origin);surfaces.secondContext=await p2.evaluate(read) as Json;
 }catch(e){errors.push(String(e));}finally{for(const c of contexts)await c.close();await controller?.close();await new Promise<void>(r=>server.close(()=>r()));}
 const expectedSimple=expected?{userAgent:expected.userAgent,platform:expected.platform,hints:expected.userAgentMetadata}:null;
 const checks=Object.entries(surfaces).map(([surface,value])=>{const actual=value as {userAgent:string;platform:string;hints:Record<string,Json>|null};const want=expectedSimple??surfaces.page as unknown as typeof expectedSimple;const mismatches:string[]=[];if(want){if(actual.userAgent!==want.userAgent)mismatches.push('userAgent');if(actual.platform!==want.platform)mismatches.push('platform');for(const key of ['platform','platformVersion','architecture','bitness','mobile','model','wow64'])if(JSON.stringify(actual.hints?.[key])!==JSON.stringify(want.hints?.[key]))mismatches.push('hints.'+key);}return {surface,passed:mismatches.length===0,mismatches,actual:value};});
 return {passed:errors.length===0&&checks.length===8&&checks.every(c=>c.passed),passedCount:checks.filter(c=>c.passed).length,total:8,checks,errors,attachedTargets:controller?.records??[],method:deep?'paused recursive CDP auto-attach, Emulation with Network fallback':'page-only override control; no JavaScript identity patches'};
}
