import { readdir,readFile,stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
export interface FontRecord {file:string;sha256:string;bytes:number;postscriptNames:string[];families:string[];error?:string}
function names(bytes:Buffer):{postscriptNames:string[];families:string[]}{
 const ps=new Set<string>(),families=new Set<string>();const faces=bytes.toString('ascii',0,4)==='ttcf'?Array.from({length:bytes.readUInt32BE(8)},(_,i)=>bytes.readUInt32BE(12+i*4)):[0];
 for(const face of faces){if(face+12>bytes.length)continue;const count=bytes.readUInt16BE(face+4);for(let t=0;t<count;t++){const record=face+12+t*16;if(record+16>bytes.length)break;if(bytes.toString('ascii',record,record+4)!=='name')continue;const offset=bytes.readUInt32BE(record+8);if(offset+6>bytes.length)continue;const n=bytes.readUInt16BE(offset+2),storage=offset+bytes.readUInt16BE(offset+4);for(let i=0;i<n;i++){const p=offset+6+i*12;if(p+12>bytes.length)break;const platform=bytes.readUInt16BE(p),id=bytes.readUInt16BE(p+6),length=bytes.readUInt16BE(p+8),start=storage+bytes.readUInt16BE(p+10);if(start+length>bytes.length||!length)continue;if(id!==1&&id!==6)continue;const raw=Buffer.from(bytes.subarray(start,start+length));const value=(platform===0||platform===3?(raw.length%2===0?raw.swap16().toString('utf16le'):''):raw.toString('latin1')).replaceAll('\0','').trim();if(value)(id===6?ps:families).add(value);}}}
 return {postscriptNames:[...ps],families:[...families]};
}
async function files(dir:string):Promise<string[]>{try{const entries=await readdir(dir,{withFileTypes:true});const result:string[]=[];for(const e of entries){const p=resolve(dir,e.name);if(e.isDirectory())result.push(...await files(p));else if(/\.(ttf|ttc|otf)$/i.test(e.name))result.push(p);}return result;}catch{return [];}}
export async function inventory():Promise<FontRecord[]>{
 const dirs=process.platform==='win32'?[resolve(process.env.WINDIR??'C:/Windows','Fonts'),resolve(process.env.LOCALAPPDATA??'','Microsoft/Windows/Fonts')]:process.platform==='darwin'?['/System/Library/Fonts','/Library/Fonts']:['/usr/share/fonts','/usr/local/share/fonts','/opt/experiment-fonts'];
 const records:FontRecord[]=[];for(const file of [...new Set((await Promise.all(dirs.map(files))).flat())].sort()){try{const info=await stat(file);if(info.size>100*1024*1024)continue;const bytes=await readFile(file);records.push({file,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length,...names(bytes)});}catch(e){records.push({file,sha256:'',bytes:0,postscriptNames:[],families:[],error:String(e)});}}
 return records;
}
export function activeLinuxFonts():string[]{if(process.platform!=='linux')return [];return execFileSync('fc-list',['-f','%{file}\n'],{encoding:'utf8'}).trim().split('\n').filter(Boolean);}
