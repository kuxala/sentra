import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
export const root=resolve(import.meta.dirname,'..');
export const hash=(value:string|Buffer):string=>createHash('sha256').update(value).digest('hex');
interface Manifest { schema: number; registeredAt: string; files: Record<string,string> }
async function paths(dir:string):Promise<string[]>{const entries=await readdir(dir,{withFileTypes:true});return (await Promise.all(entries.map(e=>e.isDirectory()?paths(resolve(dir,e.name)):Promise.resolve([resolve(dir,e.name)])))).flat();}
export async function verifyFreeze():Promise<string>{const bytes=await readFile(resolve(root,'FREEZE.json'));const m=JSON.parse(bytes.toString()) as Manifest;for(const [name,expected]of Object.entries(m.files)){if(hash(await readFile(resolve(root,name)))!==expected)throw Error('Frozen input changed: '+name);}return hash(bytes);}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const names=[resolve(root,'PROTOCOL.md'),resolve(root,'INVENTORY.md'),resolve(root,'tsconfig.json'),...(await paths(resolve(root,'src'))),...(await paths(resolve(root,'fixtures'))),...(await paths(resolve(root,'config'))),resolve(root,'../package-lock.json'),resolve(root,'../src/run.ts'),resolve(root,'../src/common.ts'),resolve(root,'../src/types.ts')];
 const files:Record<string,string>={};for(const p of names.sort())files[relative(root,p)]=hash(await readFile(p));
 await writeFile(resolve(root,'FREEZE.json'),JSON.stringify({schema:1,registeredAt:new Date().toISOString(),files},null,2)+'\n',{flag:'wx'});console.log(await verifyFreeze());
}
