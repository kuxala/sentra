// Browser-only deterministic detector: no private corpus, seed or fixture-source imports.
import type { Page } from 'playwright';
import type { Task, Finding, Observation } from './types.js';
interface ObserveOptions { page: Page; task: Task; target: string }
export async function observe({page,task,target}:ObserveOptions):Promise<Observation> {
 const values:Record<string,string>={};
 for(const c of task.checks)values[c.key]=await page.locator(c.selector).evaluate((el,property)=>property==='value'?(el as HTMLInputElement).value:property==='count'?String(el.childElementCount):el.textContent?.trim()??'',c.property);
 const geometry=await page.evaluate(()=>{
  const findings:Finding[]=[];const els=[...document.querySelectorAll<HTMLElement>('body *')].filter(e=>!['SCRIPT','STYLE'].includes(e.tagName)&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0);
  if(document.documentElement.scrollWidth>innerWidth+1)findings.push({key:'viewport',selector:'html',kind:'geometry',expected:'document fits viewport',actual:`${document.documentElement.scrollWidth} > ${innerWidth}`});
  for(const e of els){const s=getComputedStyle(e);if([...e.childNodes].some(n=>n.nodeType===Node.TEXT_NODE&&n.textContent?.trim())&&((['hidden','clip'].includes(s.overflowX)&&e.scrollWidth>e.clientWidth+1)||(['hidden','clip'].includes(s.overflowY)&&e.scrollHeight>e.clientHeight+1)))findings.push({key:'clip:'+(e.id?'#'+e.id:e.tagName.toLowerCase()),selector:(e.id?'#'+e.id:e.tagName.toLowerCase()),kind:'geometry',expected:'text fits visible box',actual:`content ${e.scrollWidth}x${e.scrollHeight}, box ${e.clientWidth}x${e.clientHeight}`});}
  const buttons=els.filter(e=>e.matches('button,input,select'));
  for(let i=0;i<buttons.length;i++)for(let j=i+1;j<buttons.length;j++){const a=buttons[i]!,b=buttons[j]!,x=a.getBoundingClientRect(),y=b.getBoundingClientRect();if(Math.min(x.right,y.right)-Math.max(x.left,y.left)>1&&Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top)>1)findings.push({key:'overlap:'+(a.id?'#'+a.id:a.tagName.toLowerCase())+':'+(b.id?'#'+b.id:b.tagName.toLowerCase()),selector:(a.id?'#'+a.id:a.tagName.toLowerCase()),kind:'geometry',expected:'controls do not overlap',actual:'overlaps '+(b.id?'#'+b.id:b.tagName.toLowerCase())});}
  return findings;
 });
 return {values,geometry,document:await page.locator('body').innerText(),platform:await page.evaluate(()=>navigator.platform)};
}
interface DetectOptions { observation: Observation; task: Task; target: string }
export function detect({observation,task,target}:DetectOptions):Finding[]{
 const findings=[...observation.geometry];
 for(const c of task.checks){const expected=c.expected==='TARGET_INSTALLER'?(target==='windows'?'app.exe':target==='linux'?'app.deb':'app.dmg'):c.expected;if(observation.values[c.key]!==expected)findings.push({key:c.key,selector:c.selector,kind:'contract',expected,actual:observation.values[c.key]??'<missing>'});}
 return findings;
}
