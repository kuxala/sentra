import { rm,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { run } from '../src/capture.js';
import { activeLinuxFonts } from './font-inventory.js';
if(process.platform!=='linux'||!process.env.SENTRA_IMAGE_ID)throw Error('Font-removal control requires owned pinned container');
const before=activeLinuxFonts();await rm('/opt/experiment-fonts',{recursive:true,force:true});const after=activeLinuxFonts();
if(before.some(p=>p.startsWith('/opt/'))||after.some(p=>p.startsWith('/opt/')))throw Error('Stock config unexpectedly exposes experimental font directories');
await writeFile(resolve(import.meta.dirname,'../evidence/stock-font-removal.json'),JSON.stringify({image:process.env.SENTRA_IMAGE_ID,removed:'/opt/experiment-fonts in disposable container only',fontconfig:process.env.FONTCONFIG_FILE,before,after,sameActiveFileList:JSON.stringify(before)===JSON.stringify(after)},null,2)+'\n',{flag:'wx'});
await run({real:true,headed:true,out:'/work/baselines/v2/stock-no-experimental-fonts/repeat-0',experiment:'stock-physical-font-removal'});
