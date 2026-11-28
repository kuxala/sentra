import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Page, BrowserContext } from 'playwright';
import type { Profile } from '../../src/types.js';
import { root } from './freeze.js';
interface IdentityObservation { probe: string; value: Record<string,unknown> }
interface Identity { chromeVersion: string; identity: IdentityObservation[] }
export async function loadProfile(name:string):Promise<Profile>{return JSON.parse(await readFile(resolve(root,'config',name+'.json'),'utf8')) as Profile;}
interface ApplyOptions { page: Page; context: BrowserContext; profile: Profile; version: string }
export async function applyProfile({page,context,profile,version}:ApplyOptions):Promise<unknown>{
 const reference=JSON.parse(await readFile(resolve(root,'config',profile.targetOs+'-identity.json'),'utf8')) as Identity;
 if(reference.chromeVersion.split('.')[0]!==version.split('.')[0])throw Error('Profile identity training reference major mismatch');
 const identity=reference.identity.find(o=>o.probe==='identity-user-agent')?.value;
 const platform=reference.identity.find(o=>o.probe==='identity-platform')?.value;
 const hints=reference.identity.find(o=>o.probe==='identity-client-hints')?.value;
 if(!identity||!platform||!hints)throw Error('Missing frozen identity training surfaces');
 await page.emulateMedia(profile.media);const cdp=await context.newCDPSession(page);
 interface Brand { brand: string; version: string }
 const brands=(v:unknown):Brand[]=>Array.isArray(v)?v.flatMap((item:unknown)=>{if(item&&typeof item==='object'&&'brand'in item&&'version'in item&&typeof item.brand==='string'&&typeof item.version==='string')return [{brand:item.brand,version:item.version}];return [];}):[];
 const metadata={platform:String(hints.platform),platformVersion:String(hints.platformVersion),architecture:String(hints.architecture),bitness:String(hints.bitness),model:String(hints.model),mobile:Boolean(hints.mobile),wow64:Boolean(hints.wow64),brands:brands(hints.brands),fullVersionList:brands(hints.fullVersionList),...(Array.isArray(hints.formFactors)?{formFactors:hints.formFactors.filter((v:unknown):v is string=>typeof v==='string')}:{})};
 await cdp.send('Emulation.setUserAgentOverride',{userAgent:String(identity.userAgent),platform:String(platform.platform),userAgentMetadata:metadata});
 if(Object.keys(profile.fonts).length)await cdp.send('Page.setFontFamilies',{fontFamilies:profile.fonts});
 return {media:profile.media,identityTrainingVersion:reference.chromeVersion,metadata,fontFamilies:profile.fonts,modifier:profile.modifierKey,limitation:'Identity/font requests do not replace native OS font files or keyboard bindings'};
}
