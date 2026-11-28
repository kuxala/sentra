import { mkdir,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { release,arch } from 'node:os';
import { chromium } from 'playwright';
import { preflight } from '../src/identity.js';
import { chromeExecutable } from '../../../src/run.js';
import { hostOs,root } from '../../../src/common.js';
if(hostOs()==='linux'&&!process.env.SENTRA_IMAGE_ID)throw Error('Linux reference requires pinned image');
const server=await chromium.launchServer({executablePath:await chromeExecutable(),headless:false});const browser=await chromium.connect(server.wsEndpoint());
try{const gate=await preflight({browser,expected:null,deep:false,extended:true});const dir=resolve(root,'baselines/v2',hostOs());await mkdir(dir,{recursive:true});await writeFile(resolve(dir,'extended-identity.json'),JSON.stringify({host:hostOs(),osRelease:release(),architecture:arch(),chromeVersion:browser.version(),gate},null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(gate));if(!(gate as {passed:boolean}).passed)process.exitCode=1;}finally{await browser.close();await server.close();}
