import { run, scrollbarsArgument } from './run.js';
const name=process.argv[2];
if(!name) throw new Error('Usage: npm run profile -- windows|macos');
const at=process.argv.indexOf('--out'); const referenceAt=process.argv.indexOf('--baseline');
await run({profileName:name,out:at>=0?process.argv[at+1]:undefined,baseline:referenceAt>=0?process.argv[referenceAt+1]:undefined,probes:process.argv.includes('--probes')?process.argv[process.argv.indexOf('--probes')+1]:undefined,scrollbars:scrollbarsArgument()});
