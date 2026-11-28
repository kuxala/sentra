import { captureSettings } from './native-settings.js';
import { resolve } from 'node:path';
import { run } from './capture.js';
import { hostOs,root } from '../../../src/common.js';
if(!['windows','macos'].includes(hostOs()))throw Error('Native reference workflow requires genuine Windows/macOS');
if(process.env.IDENTITY_ONLY==='true'){await import('../reporting/extended-reference.js');process.exit(process.exitCode??0);}
if(process.env.FONT_CONTROL_ONLY==='true'){await import('../reporting/font-control.js');await run({real:true,headed:true,out:resolve(root,'baselines/v2/font-audit',hostOs(),'repeat-0'),experiment:'font-audit'});process.exit(0);}
await captureSettings();if(process.env.SETTINGS_ONLY==='true')process.exit(0);
let failures=0;
for(const headed of [false,true])for(let repeat=0;repeat<3;repeat++){
 try{await run({real:true,headed,out:resolve(root,'baselines/v2',hostOs(),headed?'headed':'headless','repeat-'+repeat),experiment:'E1'});}catch(e){console.error(String(e));failures++;}
}
if(failures)process.exitCode=1;
