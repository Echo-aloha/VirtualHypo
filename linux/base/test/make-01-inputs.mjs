// Deterministic input only. Business files are never run on the host.
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {captureProject} from '../src/project-client.mjs';
const cases=[
  ['make','Makefile','vh3-02c-make441-01',{
    Makefile:'all:\n\t/usr/bin/gcc -std=c17 "$(VH_SRC)/main.c" -o program\n\t@test "$(MAKE_VERSION)" = "4.4.1"\n',
    'main.c':'#include <stdio.h>\n#include <stdlib.h>\n#include <unistd.h>\nint main(void){if(getuid()!=38102||getgid()!=38102)return 3;char p[512];snprintf(p,sizeof p,"%s/proof.txt",getenv("VH_OUT"));FILE *f=fopen(p,"wx");if(!f)return 4;fputs("VH3-MAKE-441",f);return fclose(f);}\n'
  }],
  ['c','negative.c','vh3-02c-c07-01',{'negative.c':'#error VH3_C07_EXPECTED_COMPILE_FAILURE\n'}]
];
export async function prepare(dir){
  const plan=[];
  for(const [language,entrypoint,idempotencyKey,files] of cases){
    const source=join(dir,language);
    mkdirSync(source);
    for(const [name,text] of Object.entries(files))writeFileSync(join(source,name),text,{flag:'wx'});
    const input={platform:'linux',project:true,language,resourceProfile:'build',entrypoint,
      source,idempotencyKey,timeoutSeconds:60,arguments:[],artifacts:language==='make'?['proof.txt']:[]};
    const {descriptor,requestDigest}=await captureProject(input);
    writeFileSync(join(dir,language+'.json'),JSON.stringify(input),{flag:'wx'});
    plan.push({descriptor,requestDigest});
  }
  return {plan,proof:createHash('sha256').update('VH3-MAKE-441').digest('hex')};
}
