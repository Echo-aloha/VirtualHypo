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
  const task={platform:'linux',timeoutSeconds:30,entrypoint:'main.py',idempotencyKey:'vh3-project-d1-01',artifacts:['proof.txt']};
  const d1=join(dir,'d1');make(d1);
  const text="import os,pathlib\nassert os.getuid()==os.getgid()==38102\npathlib.Path(os.environ['VH_OUT'],'proof.txt').write_text('D1 OK')\nprint('D1 OK')\n";
  write(join(d1,'main.py'),text);
  const normal=normalizeTask(target,task,[{path:'main.py',sha256:hash(text),size:Buffer.byteLength(text),content:Buffer.from(text).toString('base64')}]);
  const project=join(dir,'project');make(project);
  for(const name of ['app','pkg','data','tests'])make(join(project,name));
  const files={
    'app/main.py':"import os,sys,pathlib\nfrom pkg.reader import load\nfrom tests.check import check\nassert os.getuid()==os.getgid()==38102\nroot=pathlib.Path(__file__).resolve().parents[1]\ndata=load(root)\ncheck(data,root)\nout=pathlib.Path(os.environ['VH_OUT'])\n(out/'nested').mkdir()\n(out/'nested'/'proof.txt').write_text('B OK')\n(out/'payload.bin').write_bytes(data[:4000000])\nprint(len(data),os.getuid(),os.getgid())\n",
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
  const req={...task,project:true,entrypoint:'app/main.py',source:project,idempotencyKey:'vh3-project-full-01',
    artifacts:['nested/proof.txt','payload.bin']};
  write(join(dir,'d1.json'),JSON.stringify({...task,source:d1}));
  write(join(dir,'project.json'),JSON.stringify(req));
  const {descriptor,requestDigest}=await captureProject(req);
  return {d1:normal.requestDigest,d1Proof:hash('D1 OK'),project:requestDigest,descriptor,rawBytes:n,
    output:hash(raw.subarray(0,4000000)),proof:hash('B OK')};
}
