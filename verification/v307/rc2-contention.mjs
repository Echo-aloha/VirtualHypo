// Evaluate real, role-local helpers in memory with fake child responses.
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
const text=name=>readFileSync(new URL('../../'+name,import.meta.url),'utf8');
const failure=code=>Object.assign(Error(code),{code});
for(const image of ['client/image','linux/image/Controller','windows/image']){
  const src=text(image+'/src/handoff.mjs.in');
  const role=image==='windows/image'?'windows':'linux';
  let ms=0,attempts=0,results=[];
  function spawnSync(exe,args,options){
    assert.equal(args[0],role);
    assert(options.timeout<=2600-ms && options.timeout>0);
    attempts++;ms+=800;
    const reply=results.shift();
    if(reply==='LOST')return {error:new Error(),status:null};
    return {status:0,stdout:reply};
  }
  const gate=runInNewContext(src.slice(src.indexOf('const gate='),src.indexOf('// Delay only'))
    .replaceAll('export ','')+'\n;({handoff,requireTurn})',
    {failure,spawnSync,performance:{now:()=>ms},process:{env:{},pid:1},Atomics:{wait:(_,i,j,d)=>ms+=d}});
  function start(...values){results=values;attempts=ms=0}
  for(const op of ['reserve','enter','bind','check','idle','closing','stop','session']){
    start('CONTENDED','OK');gate.requireTurn(role,op);assert.equal(attempts,2);
    for(const status of ['WAIT','CAPACITY','FENCED','UNKNOWN','LOST']){
      start(status,'OK');
      assert.throws(()=>gate.requireTurn(role,op),{code:'HANDOFF_'+(status==='LOST'?'UNKNOWN':status)});
      assert.equal(attempts,1);
    }
    start('CONTENDED','CONTENDED','CONTENDED','OK');
    assert.throws(()=>gate.requireTurn(role,op),{code:'HANDOFF_CONTENDED'});
    assert(ms<=2600 && attempts<=3);
  }
  console.log('PASS',image,'temporary lock contention only, bounded attempts, no replay after unknown');
}
const win=text('windows/image/src/windows-business.mjs');
const bind=win.slice(win.indexOf("        try{guard('bind');}"),win.indexOf('        projects.bindBoot'));
for(const code of ['HANDOFF_CONTENDED','HANDOFF_FENCED','HANDOFF_UNKNOWN']){
  const calls=[];
  const run=runInNewContext('(function(){let failure;'+bind+'})',{guard:()=>{throw failure(code)},persistent:true,
    live:{},host:{},controlWindowsRuntime:(_db,_pin,_live,action)=>calls.push(action)});
  if(code==='HANDOFF_CONTENDED'){run();assert.deepEqual(calls,['RELEASE'])}
  else{assert.throws(run,{code});assert.equal(calls.length,0)}
}
console.log('PASS unused Windows session drains only after confirmed bind contention');
