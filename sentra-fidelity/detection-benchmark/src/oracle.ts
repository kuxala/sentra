// Private independent condition measurements; this module is not imported by the detector.
import type { Page } from 'playwright';
import type { Seed } from './types.js';
interface OracleOptions { page: Page; seed: Seed; target: string }
export async function verify({page,seed,target}:OracleOptions):Promise<boolean> {
 if(seed.oracle==='clean')return true;
 if(seed.oracle==='contract'){const actual=await page.locator(seed.target).textContent();const expected=seed.expected==='TARGET_INSTALLER'?(target==='windows'?'app.exe':target==='linux'?'app.deb':'app.dmg'):seed.expected;return actual?.trim()===expected;}
 return page.evaluate(s=>{
 const e=document.querySelector<HTMLElement>(s.target);if(!e)throw Error('Missing oracle element');
 const r=e.getBoundingClientRect();
 if(s.oracle==='document')return r.right<=document.documentElement.clientWidth+1;
 if(s.oracle==='clip')return e.scrollWidth-e.clientWidth<=1&&e.scrollHeight-e.clientHeight<=1;
 if(s.oracle==='scroll'){const parent=e.parentElement!;return r.width<=parent.clientWidth+1;}
 if(s.oracle==='overlap'){const b=document.querySelector('#cancel')!.getBoundingClientRect();return r.right<=b.left+1||b.right<=r.left+1||r.bottom<=b.top+1||b.bottom<=r.top+1;}
 throw Error('Unknown private oracle');
 },seed);
}
