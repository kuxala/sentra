import { mkdtemp,rm,mkdir,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { chromeExecutable } from '../../../src/run.js';
import { hostOs,root } from '../../../src/common.js';
export async function captureSettings():Promise<void>{
 if(!['windows','macos'].includes(hostOs()))throw Error('Reference settings require genuine target OS');
 const userData=await mkdtemp(resolve(tmpdir(),'sentra-v2-font-settings-'));const executablePath=await chromeExecutable();
 const context=await chromium.launchPersistentContext(userData,{executablePath,headless:true});
 try{const page=await context.newPage();await page.goto('chrome://settings/fonts');const fontPreferences=await Promise.race([page.evaluate("new Promise(resolve=>{if(!globalThis.chrome?.settingsPrivate)return resolve({unsupported:true});const done=prefs=>resolve(prefs.filter(p=>/font/i.test(p.key)));const p=chrome.settingsPrivate.getAllPrefs(done);if(p?.then)p.then(done)})"),new Promise((_,reject)=>setTimeout(()=>reject(Error('Font settings API deadline')),5000))]);
 const dir=resolve(root,'baselines/v2',hostOs());await mkdir(dir,{recursive:true});await writeFile(resolve(dir,'settings.json'),JSON.stringify({hostOs:hostOs(),chromeVersion:context.browser()?.version(),executablePath,method:'stock Chrome default persistent context, chrome.settingsPrivate.getAllPrefs, filtered to font preferences',fontPreferences},null,2)+'\n',{flag:'wx'});
 }finally{await context.close();await rm(userData,{recursive:true,force:true});}
}
if(process.argv[1]&&resolve(process.argv[1])===resolve(import.meta.filename))await captureSettings();
