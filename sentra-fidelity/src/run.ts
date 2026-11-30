import { createServer } from 'node:http';
import { mkdir, readFile, readdir, writeFile, access } from 'node:fs/promises';
import { resolve, basename, join } from 'node:path';
import { release, arch } from 'node:os';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import type { Page } from 'playwright';
import { applyCompatToPage, compatLaunchFor, contextOptionsFor, getBuiltInProfile, pressKey, verifyCompat } from '@sentra/runner/public';
import type { CompatSummary } from '@sentra/runner/public';
import type { BrowserProfile } from '@sentra/contracts';
import { root, hostOs, filesHash, loadRun, findBaseline } from './common.js';
import type { Profile, Run, Json, Category, Observation, Os } from './types.js';
/** `scrollbars` overrides the launch: `hidden` = Playwright's default `--hide-scrollbars` (how the 26-probe reference baselines were captured), `shown` = without it (how the v2 references were captured). */
interface RunOptions { real?: boolean; profileName?: string; viaRunner?: string; out?: string; baseline?: string; probes?: string; scrollbars?: 'hidden' | 'shown' }
type PressKey = (key: string) => Promise<void>;
function targetOsOf(profile: BrowserProfile): Os { const platform=profile.identity?.clientHints.platform; if(platform==='Windows')return 'windows'; if(platform==='macOS')return 'macos'; if(platform==='Android')return 'android'; return 'linux'; }
/** Fidelity-side description of a runner profile, so the scorer's target-OS and viewport checks apply unchanged. */
function bridgeProfile(profile: BrowserProfile): Profile { return {name:`runner-${profile.id}`,targetOs:targetOsOf(profile),viewport:profile.screen.viewport,deviceScaleFactor:profile.screen.deviceScaleFactor,touch:profile.screen.touch,scrollbarStyle:profile.scrollbar??'native',fonts:{},modifierKey:profile.input?.primaryModifier==='meta'||(profile.input===undefined&&hostOs()==='macos')?'Meta':'Control',media:{colorScheme:'light',reducedMotion:'no-preference',forcedColors:'none'}}; }
function argument(name: string): string | undefined { const index=process.argv.indexOf(name); return index<0 ? undefined : process.argv[index+1]; }
export function scrollbarsArgument(): 'hidden'|'shown'|undefined { const value=argument('--scrollbars'); if(value===undefined) return undefined; if(value==='hidden'||value==='shown') return value; throw new Error('--scrollbars must be hidden or shown'); }
export async function chromeExecutable(): Promise<string> {
 const candidates = process.env.CHROME_PATH ? [process.env.CHROME_PATH] : hostOs()==='macos' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : hostOs()==='windows' ? [join(process.env.PROGRAMFILES??'C:\\Program Files','Google/Chrome/Application/chrome.exe'), join(process.env['PROGRAMFILES(X86)']??'C:\\Program Files (x86)','Google/Chrome/Application/chrome.exe'), join(process.env.LOCALAPPDATA??'', 'Google/Chrome/Application/chrome.exe')] : ['/usr/bin/google-chrome-stable','/usr/bin/google-chrome','/opt/google/chrome/chrome'];
 for(const candidate of candidates) { try { await access(candidate); return candidate; } catch { /* Try next stock Chrome installation. */ } }
 throw new Error('Stock Google Chrome not found. Install Chrome or set CHROME_PATH. Chromium is deliberately not substituted.');
}
function parseProfile(value: unknown): Profile {
 if(!value || typeof value!=='object') throw new Error('Invalid profile');
 const p=value as Partial<Profile>;
 if(typeof p.name!=='string' || !['windows','macos','linux'].includes(p.targetOs??'') || !p.viewport || !Number.isInteger(p.viewport.width) || !Number.isInteger(p.viewport.height) || p.viewport.width<1 || p.viewport.height<1 || typeof p.touch!=='boolean' || !Number.isFinite(p.deviceScaleFactor) || (p.deviceScaleFactor??0)<=0 || !['Control','Meta'].includes(p.modifierKey??'') || !['native','overlay','classic'].includes(p.scrollbarStyle??'') || !p.media || !p.fonts) throw new Error('Profile does not match the required schema');
 return p as Profile;
}
async function driveInput(options: { page: Page; name: string; modifier: string; touch: boolean; press: PressKey }): Promise<void> {
 const {page,name,modifier,touch,press}=options;
 if(name.startsWith('input-select-all-')) { await page.locator('#editor').focus(); await page.locator('#editor').evaluate((e: HTMLInputElement)=>e.setSelectionRange(e.value.length,e.value.length)); await press(`${name.endsWith('control')?'Control':'Meta'}+a`); }
 if(name==='input-copy-paste') {
  await page.evaluate(()=>{ const w=window as unknown as {events:string[]};w.events=[];for(const t of ['copy','paste'])document.addEventListener(t,()=>w.events.push(t)); });
  await page.locator('#source').focus(); await page.locator('#source').evaluate((e: HTMLInputElement)=>e.select()); await press(`${modifier}+c`); await page.locator('#destination').focus(); await press(`${modifier}+v`);
 }
 if(name==='input-pointer-events') { if(touch) await page.locator('#target').tap(); else await page.locator('#target').click(); }
}
export async function run(options: RunOptions): Promise<string> {
 if([options.real,options.profileName,options.viaRunner].filter(Boolean).length!==1) throw new Error('Choose exactly one of --real, --profile NAME or --via-runner PROFILE_ID');
 let profile: Profile|null=null;
 let runnerProfile: BrowserProfile|null=null;
 if(options.profileName) { if(!/^[a-z0-9-]+$/.test(options.profileName)) throw new Error('Invalid profile name'); profile=parseProfile(JSON.parse(await readFile(resolve(root,'profiles',options.profileName+'.json'),'utf8')) as unknown); }
 if(options.viaRunner) { runnerProfile=getBuiltInProfile(options.viaRunner)??null; if(!runnerProfile) throw new Error(`Unknown runner profile ${options.viaRunner}`); profile=bridgeProfile(runnerProfile); }
 const probesDir=resolve(root,options.probes??'probes');
 const executable=await chromeExecutable();
 const flags: string[]=[];
 if(!runnerProfile && profile?.scrollbarStyle==='overlay') flags.push('--enable-features=OverlayScrollbar,FluentOverlayScrollbar');
 if(!runnerProfile && profile?.scrollbarStyle==='classic') flags.push('--disable-features=OverlayScrollbar,FluentOverlayScrollbar');
 // The runner's launch for this profile (compat/session.ts); the stock channel is satisfied by CHROME_PATH (Chrome for Testing pin, index question 4).
 const runnerLaunch=runnerProfile ? compatLaunchFor(runnerProfile) : null;
 const runnerShows=runnerLaunch?.showScrollbars??false;
 const showScrollbars=options.scrollbars ? options.scrollbars==='shown' : runnerShows;
 const ignoreDefaultArgs=[...(runnerLaunch?.ignoreDefaultArgs??[]).filter(arg=>arg!=='--hide-scrollbars'),...(showScrollbars?['--hide-scrollbars']:[])];
 const browser=await chromium.launch({executablePath:executable,headless:true,args:[...flags,...(runnerLaunch?.args??[])],...(ignoreDefaultArgs.length?{ignoreDefaultArgs}:{})});
 let server: ReturnType<typeof createServer>|undefined;
 let output: string|undefined;
 try {
  const chromeVersion=browser.version(); const chromeMajor=Number(chromeVersion.split('.')[0]);
  let baselineSource: string|null=null; let reference: Run|undefined;
  if(profile) { baselineSource=options.baseline ? resolve(options.baseline) : await findBaseline({os:profile.targetOs,major:chromeMajor}).catch(()=>null); if(baselineSource) { reference=await loadRun(baselineSource); if(reference.mode!=='real'||reference.hostOs!==profile.targetOs||reference.chromeMajor!==chromeMajor) throw new Error('Profile reference must be a genuine target OS baseline of the same Chrome major'); } }
  const suiteHash=await filesHash(probesDir); const harnessHash=await filesHash(resolve(root,'src'));
  output=options.out ? resolve(options.out) : options.real ? resolve(root,'baselines',hostOs(),chromeVersion) : resolve(root,'runs',`${profile!.name}-${Date.now()}`);
  // mkdir without recursive on the final directory prevents accidental baseline overwrite.
  await mkdir(resolve(output,'..'),{recursive:true}); await mkdir(output); await mkdir(resolve(output,'screenshots'));
  const names=(await readdir(probesDir)).filter(n=>n.endsWith('.html')).sort();
  server=createServer((request,response)=>{ const name=(request.url??'').split('?')[0]!.slice(1); if(!names.includes(name)) {response.writeHead(404);response.end();return;} void readFile(resolve(probesDir,name)).then(data=>{response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'none'; img-src 'none'"});response.end(data);}).catch(()=>{response.writeHead(500);response.end();}); });
  await new Promise<void>(done=>server!.listen(0,'127.0.0.1',done));
  const address=server.address(); if(!address || typeof address==='string') throw new Error('No probe server port');
  const origin=`http://127.0.0.1:${address.port}`;
  const viewport=profile?.viewport??{width:1280,height:900}; const deviceScaleFactor=profile?.deviceScaleFactor??1;
  // --via-runner: the runner's own context options (screen, touch, isMobile, blocked service workers, locale, timezone).
  const context=await browser.newContext(runnerProfile ? contextOptionsFor(runnerProfile) : {viewport,deviceScaleFactor,hasTouch:profile?.touch??false});
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort('blockedbyclient'));
  const applied: string[]=[]; const limitations: string[]=[];
  if(profile) { limitations.push('Platform identity is not OS equivalence; native OS keyboard bindings, system font rendering and native controls may remain host-specific.'); if(!reference)limitations.push('No same-major genuine target baseline available: this run cannot establish target fidelity.'); }
  let compat: CompatSummary|null=null;
  if(runnerProfile) {
   // Same session-open checks the runner runs (engine major, required fonts, identity and gutter read-back); a block aborts the capture.
   const check=await context.newPage();
   try { const checkCdp=await context.newCDPSession(check); compat=await applyCompatToPage({cdp:checkCdp,profile:runnerProfile}); const verification=await verifyCompat({page:check,cdp:checkCdp,profile:runnerProfile,browserVersion:browser.version(),launchShowsScrollbars:showScrollbars}); if(verification.status==='blocked') throw new Error(`Runner compat blocked: ${verification.reason}`); applied.push(`runner ${runnerProfile.id} r${runnerProfile.revision} ${runnerProfile.resolvedHash}: ${[...compat.applied,`read back: ${verification.readBack.join(', ')}`].join('; ')}`); }
   finally { await check.close(); }
   limitations.push(...compat.notApplied.map(item=>'Runner compat not applied: '+item),...compat.detectable.map(item=>'Runner compat page-detectable: '+item));
   if(options.scrollbars && showScrollbars!==runnerShows) limitations.push(`Scrollbars forced ${options.scrollbars} to match the baseline capture flags; the runner profile's scrollbar axis (${runnerProfile.scrollbar}) is not exercised by this run.`);
  }
  const observations: Observation[]=[];
  for(const filename of names) {
   const name=basename(filename,'.html'); const page=await context.newPage();
   try {
    let press: PressKey=key=>page.keyboard.press(key);
    if(runnerProfile) {
     const cdp=await context.newCDPSession(page);
     await applyCompatToPage({cdp,profile:runnerProfile});
     const input=runnerProfile.input;
     press=key=>pressKey({page,key,input});
    } else if(profile) {
     await page.emulateMedia(profile.media);
     const cdp=await context.newCDPSession(page);
     const refIdentity=reference?.observations.find(o=>o.probe==='identity-user-agent')?.value;
     const refHints=reference?.observations.find(o=>o.probe==='identity-client-hints')?.value;
     const refPlatform=reference?.observations.find(o=>o.probe==='identity-platform')?.value;
     const ua=profile.useReferenceIdentity && refIdentity && typeof refIdentity==='object' && !Array.isArray(refIdentity) ? String(refIdentity.userAgent) : profile.userAgent?.replaceAll('{{chromeVersion}}',chromeVersion);
     const platform=profile.useReferenceIdentity && refPlatform && typeof refPlatform==='object' && !Array.isArray(refPlatform) ? String(refPlatform.platform) : profile.platform;
     const hints=profile.useReferenceIdentity && reference && refHints && typeof refHints==='object' && !Array.isArray(refHints) ? refHints : undefined;
     function brands(key:string):{brand:string;version:string}[] { const value=hints?.[key]; return Array.isArray(value)?value.flatMap(v=>v&&typeof v==='object'&&!Array.isArray(v)&&typeof v.brand==='string'&&typeof v.version==='string'?[{brand:v.brand,version:v.version}]:[]):[]; }
     const metadata=hints ? {platform:String(hints.platform),platformVersion:String(hints.platformVersion),architecture:String(hints.architecture),bitness:String(hints.bitness),model:String(hints.model),mobile:Boolean(hints.mobile),wow64:Boolean(hints.wow64),brands:brands('brands'),fullVersionList:brands('fullVersionList'),...(Array.isArray(hints.formFactors)?{formFactors:hints.formFactors.filter((v):v is string=>typeof v==='string')}:{})} : profile.clientHints ? {...profile.clientHints, brands:[{brand:'Google Chrome',version:String(chromeMajor)},{brand:'Chromium',version:String(chromeMajor)}],fullVersionList:[{brand:'Google Chrome',version:chromeVersion},{brand:'Chromium',version:chromeVersion}]} : undefined;
     if(ua && ua!=='reference') { await cdp.send('Emulation.setUserAgentOverride',{userAgent:ua,platform:platform==='reference'?undefined:platform,userAgentMetadata:metadata}); applied.push(name+': identity via CDP'); }
     if(Object.keys(profile.fonts).length) { await cdp.send('Page.setFontFamilies',{fontFamilies:profile.fonts}); applied.push(name+': generic font families via CDP (no font files installed)'); }
    }
    await page.goto(origin+'/'+filename,{waitUntil:'load'});
    await page.addStyleTag({content:'*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}'});
    await page.evaluate(async()=>{await document.fonts.ready;await new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));});
    await driveInput({page,name,modifier:profile?.modifierKey??(hostOs()==='macos'?'Meta':'Control'),touch:profile?.touch??false,press});
    await page.locator('body').evaluate(e=>{e.style.cursor='none';});
    const category=await page.locator('meta[name="category"]').getAttribute('content') as Category;
    const value=await page.evaluate(async()=>{const w=window as unknown as {__probe:()=>Promise<Json>}; return await w.__probe();});
    const boxes=await page.evaluate(()=>Array.from(document.querySelectorAll('*')).map((e,index)=>{const b=e.getBoundingClientRect();return {key:e.id?'#'+e.id:`${index}:${e.tagName.toLowerCase()}`,tag:e.tagName.toLowerCase(),box:{x:b.x,y:b.y,width:b.width,height:b.height}};}));
    const screenshot=`screenshots/${name}.png`;await page.screenshot({path:resolve(output,screenshot),animations:'disabled',caret:'hide',scale:'device'});
    observations.push({probe:name,category,value,boxes,screenshot});
   } catch(error) { observations.push({probe:name,category:name.split('-')[0] as Category,value:null,boxes:[],screenshot:'',error:String(error)}); }
   finally { await page.close(); }
  }
  let suiteRevision='unknown';try {suiteRevision=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();}catch {/* Source archive without git metadata. */}
  const result: Run={schema:1,id:basename(output),capturedAt:new Date().toISOString(),mode:profile?'profile':'real',hostOs:hostOs(),osRelease:release(),architecture:arch(),chromeVersion,chromeMajor,executable,headless:true,viewport,deviceScaleFactor,suiteHash,harnessHash,suiteRevision,profile,baselineSource,applied,limitations,observations};
  await writeFile(resolve(output,'run.json'),JSON.stringify(result,null,2)+'\n');
  await writeFile(resolve(root,profile?'.last-profile':'.last-real'),output+'\n');
  console.log(JSON.stringify({output,chromeVersion,hostOs:hostOs(),probes:observations.length,errors:observations.filter(o=>o.error).length}));
  if(observations.some(o=>o.error)) throw new Error(`Probe failures saved in ${output}/run.json`);
  return output;
 } finally {await browser.close();if(server)await new Promise<void>((done,reject)=>server!.close(e=>e?reject(e):done()));}
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) run({real:process.argv.includes('--real'),profileName:argument('--profile'),viaRunner:argument('--via-runner'),out:argument('--out'),baseline:argument('--baseline'),probes:argument('--probes'),scrollbars:scrollbarsArgument()}).catch(error=>{console.error(String(error));process.exitCode=1;});
