import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { readFile,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
if(process.platform!=='linux'||!process.env.SENTRA_IMAGE_ID)throw Error('Diagnostics require pinned Linux container');
const root=resolve(import.meta.dirname,'..');
const defaults=await chromium.launchServer({executablePath:'/usr/bin/google-chrome',headless:true});
const defaultArgs=defaults.process().spawnargs;await defaults.close();
await writeFile(resolve(root,'evidence/default-automation-flags.json'),JSON.stringify({playwright:'1.65.1',image:process.env.SENTRA_IMAGE_ID,arguments:defaultArgs,removedInV2:['--hide-scrollbars','--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4']},null,2)+'\n',{flag:'wx'});
const server=await chromium.launchServer({executablePath:'/usr/bin/google-chrome',headless:false});const browser=await chromium.connect(server.wsEndpoint());
try{
 const context=await browser.newContext({viewport:{width:1280,height:900}}),page=await context.newPage();const cdp=await context.newCDPSession(page);await cdp.send('DOM.enable');await cdp.send('CSS.enable');
 const families=['Arial','Arial Black','Andale Mono','Comic Sans MS','Courier New','Georgia','Impact','Times New Roman','Trebuchet MS','Verdana','Webdings','Selawik','Segoe UI','Consolas'];const proof:unknown[]=[];
 for(const family of families){await page.setContent('<!doctype html><span id="sample" style="font-size:20px">AV To Wi 0123456789</span>');await page.locator('#sample').evaluate((e,family)=>{(e as HTMLElement).style.fontFamily='"'+family+'"';},family);await page.evaluate(async()=>{await document.fonts.ready;await new Promise<void>(r=>requestAnimationFrame(()=>r()));});const doc=await cdp.send('DOM.getDocument');const node=await cdp.send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#sample'});const actual=await cdp.send('CSS.getPlatformFontsForNode',{nodeId:node.nodeId});const fc=execFileSync('fc-match',['-f','%{file}\n%{family}\n%{postscriptname}\n',':family='+family],{encoding:'utf8'});const file=fc.split('\n')[0]!;proof.push({family,fontconfig:fc,fileSha256:createHash('sha256').update(await readFile(file)).digest('hex'),browser:actual,scope:'Latin sentinel font file resolution, not a Windows/macOS fidelity score; Consolas is deliberately uninstalled'});}
 const generic:unknown[]=[];
 for(const fixed of ['Courier New','Arial','Consolas']){await cdp.send('Page.setFontFamilies',{fontFamilies:{fixed}});await page.setContent('<!doctype html><span id="sample" style="font:20px monospace">iiii WWWW AV To</span>');await page.evaluate(async()=>{await document.fonts.ready;await new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));});const doc=await cdp.send('DOM.getDocument');const node=await cdp.send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#sample'});generic.push({fixed,fonts:await cdp.send('CSS.getPlatformFontsForNode',{nodeId:node.nodeId}),box:await page.locator('#sample').boundingBox()});}
 await writeFile(resolve(root,'evidence/font-file-verification.json'),JSON.stringify({image:process.env.SENTRA_IMAGE_ID,fontconfig:process.env.FONTCONFIG_FILE,proof,genericFontCdpPositiveControl:generic,selectionImpact:'none; diagnostic collected after decision freeze and not used for tuning'},null,2)+'\n',{flag:'wx'});
 await context.close();
}finally{await browser.close();await server.close();}
