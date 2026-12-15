import {run,mock} from 'node:test';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {writeFile,statfs} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const storage=await statfs(tmpdir());
mock.method(fs,'statfs',async()=>({...storage,bavail:Math.ceil(160*1024**2/storage.bsize)}));
syncBuiltinESMExports();
const details={mockCapacityMiB:160,free:storage.bavail*storage.bsize,passed:[],fail:[]};
for await(const {type,data} of run({files:[path.resolve(import.meta.dirname,'test/windows-transfer-diagnostics.test.mjs')],isolation:'none'})){
  if(type==='test:pass')details.passed.push(data.name);
  if(type==='test:fail'){
    const error=data.details.error.cause??data.details.error;
    details.fail.push([data.name,error.stack]);
  }
}
await writeFile(path.join(process.env.VH_OUT||process.cwd(),'wire.json'),JSON.stringify(details));
console.log(details.free,details.passed.length,details.fail.length,details.fail[0]);
if(details.fail.length||details.passed.length!==20)process.exitCode=1;
