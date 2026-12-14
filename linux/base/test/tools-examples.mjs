// Deterministic data only. Neither generate nor run a child process.
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {captureProject} from '../src/project-client.mjs';
import {hash} from '../src/request.mjs';
import {normalizeTask} from '../src/task-model.mjs';
import {target} from '../src/e-profile.mjs';
export async function examples(dir){
  const make=(p)=>mkdirSync(p);
  const write=(p,bytes)=>writeFileSync(p,bytes,{flag:'wx'});
  const task={platform:'linux',project:true,timeoutSeconds:60};
  const project=join(dir,'project');make(project);
  for(const name of ['app','pkg','data','tests'])make(join(project,name));
  const files={
    'app/main.py':"import os,sys,pathlib\nfrom pkg.reader import load\nfrom tests.check import check\nassert os.getuid()==os.getgid()==38102\nroot=pathlib.Path(__file__).resolve().parents[1]\ndata=load(root)\ncheck(data,root)\nout=pathlib.Path(os.environ['VH_OUT'])\n(out/'nested').mkdir()\n(out/'nested'/'proof.txt').write_text('C OK')\n(out/'payload.bin').write_bytes(data[:4000000])\nprint(len(data),os.getuid(),os.getgid())\n",
    'pkg/__init__.py':'',
    'pkg/reader.py':"def load(root):\n    return (root/'data'/'raw.bin').read_bytes()\n",
    'tests/__init__.py':'',
    'tests/check.py':"import json,os\ndef check(data,root):\n    assert data[:256]==bytes(range(256)) and not os.access(root/'app'/'main.py',os.W_OK)\n    assert json.loads((root/'data'/'config.json').read_text())['tag']=='offline'\n",
    'data/config.json':'{"tag":"offline"}'
  };
  for(const [name,v] of Object.entries(files))write(join(project,name),v);
  for(let i=0;i<505;i++)write(join(project,'data','empty'+i),'');
  const n=8388608-Object.values(files).reduce((n,s)=>n+Buffer.byteLength(s),0);
  const raw=Buffer.alloc(n);for(let i=0;i<n;i++)raw[i]=i%256;
  write(join(project,'data','raw.bin'),raw);
  const req={...task,project:true,entrypoint:'app/main.py',source:project,idempotencyKey:'vh3-tools-py-01',
    artifacts:['nested/proof.txt','payload.bin']};
  const plan=[];
  async function save(q,proof){
    const {descriptor,requestDigest}=await captureProject(q);
    write(join(dir,plan.length+'.json'),JSON.stringify(q));
    plan.push({name:q.language??'legacy',descriptor,requestDigest,proof:proof?hash(proof):null});
  }
  await save(req,'C OK');
  const code='#include <stdio.h>\n#include <stdlib.h>\n#include <unistd.h>\nint main(void){if(getuid()!=38102 || getgid()!=38102)return 3;char p[512];snprintf(p,sizeof p,"%s/proof.txt",getenv("VH_OUT"));FILE *f=fopen(p,"wx");if(!f)return 4;fputs("C17",f);return fclose(f);}\n';
  const cpp='#include <cstdlib>\n#include <fstream>\n#include <string>\nint main(){std::ofstream f(std::string(std::getenv("VH_OUT"))+"/proof.txt");f<<"CPP17";return !f;}\n';
  const script='set -eu\ntest "$1" = "hello world"\ntest "$UID" = 38102\nprintf BASH > "$VH_OUT/proof.txt"\n';
  const node="const fs=require('node:fs'); const assert=require('node:assert/strict');assert.equal(process.getuid(),38102);assert.equal(process.getgid(),38102);assert.equal(process.argv[2],'hello world');fs.writeFileSync(process.env.VH_OUT+'/proof.txt',require('./lib.cjs'));\n";
  for(const [language,entrypoint,source,proof,other={}] of [
    ['node','index.cjs',node,'NODE',{'lib.cjs':"module.exports='NODE';\n"}],
    ['bash','main.sh',script,'BASH'],['c','hello.c',code,'C17'],['cpp','hello.cpp',cpp,'CPP17'],
    ['make','Makefile','all:\n\t/usr/bin/gcc -std=c17 "$(VH_SRC)/main.c" -o program\n','C17',{'main.c':code}],
    ['c','bad.c','#error TOOLCHAIN_EXPECTED_FAILURE\n',null]]){
    const dirPath=join(dir,'case'+plan.length);make(dirPath);
    for(const [f,data] of Object.entries({...other,[entrypoint]:source}))write(join(dirPath,f),data);
    await save({...task,source:dirPath,language,entrypoint,arguments:['hello world'],artifacts:proof?['proof.txt']:[],
      resourceProfile:['node','bash'].includes(language)?'dev':'build',idempotencyKey:'vh3-tools-'+language+'-'+plan.length},proof);
  }
  return {plan,output:hash(raw.subarray(0,4000000))};
}
