import { createServer } from 'node:http';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { release,arch } from 'node:os';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { inventory,activeLinuxFonts } from './font-inventory.js';
import { chromeExecutable } from '../../../src/run.js';
import { root,hostOs } from '../../../src/common.js';
const analysis=resolve(import.meta.dirname,'..');if(hostOs()==='linux'&&!process.env.SENTRA_IMAGE_ID)throw Error('Linux control requires pinned Docker image');
const out=resolve(root,'baselines/v2/font-control-v1',hostOs(),process.env.SENTRA_CONTROL_VARIANT??'stock');await mkdir(out,{recursive:true});
const font=await readFile(resolve(analysis,'controls/fonts/selawk.ttf')),html=await readFile(resolve(analysis,'controls/same-font.html'));const fontSha256=createHash('sha256').update(font).digest('hex');
const before=await inventory();await writeFile(resolve(out,'font-inventory.json'),JSON.stringify({host:hostOs(),osRelease:release(),architecture:arch(),records:before,activeLinuxFonts:activeLinuxFonts()},null,2)+'\n',{flag:'wx'});
const server=createServer((req,res)=>{res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type',req.url==='/font.ttf'?'font/ttf':'text/html; charset=utf-8');res.end(req.url==='/font.ttf'?font:html);});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();if(!address||typeof address==='string')throw Error('No font control port');
try{for(let repetition=0;repetition<3;repetition++){
 const dir=resolve(out,'repeat-'+repetition);await mkdir(dir);const owned=await chromium.launchServer({executablePath:await chromeExecutable(),headless:false});const browser=await chromium.connect(owned.wsEndpoint());
 try{const context=await browser.newContext({viewport:{width:1280,height:900},deviceScaleFactor:1});const page=await context.newPage();await page.goto('http://127.0.0.1:'+address.port);await page.evaluate(async()=>{await document.fonts.load('16px SentraBundledControl');await document.fonts.ready;await new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));});
 const values=await page.locator('.sample').evaluateAll(elements=>elements.map(e=>{const box=e.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(e);return {id:e.id,text:e.textContent,width:box.width,height:box.height,lineCount:new Set([...range.getClientRects()].map(r=>Math.round(r.top*100)/100)).size};}));
 const cdp=await context.newCDPSession(page);await cdp.send('DOM.enable');await cdp.send('CSS.enable');const doc=await cdp.send('DOM.getDocument');const used=[];for(const value of values){const node=await cdp.send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#'+value.id});used.push({id:value.id,...await cdp.send('CSS.getPlatformFontsForNode',{nodeId:node.nodeId})});}
 if(used.some(v=>v.fonts.length!==1||!v.fonts[0]!.isCustomFont))throw Error('Web-font fallback invalidates same-file control');
 await page.screenshot({path:resolve(dir,'control.png'),animations:'disabled',caret:'hide'});await writeFile(resolve(dir,'control.json'),JSON.stringify({host:hostOs(),osRelease:release(),architecture:arch(),chromeVersion:browser.version(),fontSha256,fontBytes:font.length,viewport:{width:1280,height:900},deviceScaleFactor:1,mode:'headed',image:process.env.SENTRA_IMAGE_ID??null,fontconfig:process.env.FONTCONFIG_FILE??null,values,used,arguments:owned.process().spawnargs},null,2)+'\n');await context.close();
 }finally{await browser.close();await owned.close();}
 }
 const after=await inventory();await writeFile(resolve(out,'inventory-stability.json'),JSON.stringify({unchanged:JSON.stringify(before)===JSON.stringify(after)},null,2)+'\n',{flag:'wx'});
}finally{await new Promise<void>(r=>server.close(()=>r()));}
