import assert from 'node:assert/strict';
import {test} from 'node:test';
import {wakeWindows} from '../src/windows-demand.mjs';

const ready={platform:'windows',scope:'windows-dev',identity:'OS_PIPE',dispatchable:false,
  acceptsDevelopmentJobs:true,taskGrant:{id:'candidate'},project:{version:2}};
const unavailable=()=>{throw Object.assign(new Error('NO_SERVER'),{code:'NO_SERVER'});};
function simulated(lifecycle, limit=5000) {
  let time=0, calls=0;
  return {now:()=>time,pause:async ms=>{time+=ms;},start:async()=>{calls++;},lifecycle,limit,starts:()=>calls};
}

test('ordinary Windows cold start requests the fixed task once and waits for an authenticated grant', async()=>{
  const io=simulated(()=>({Phase:!io.starts()?'RECOVERED':io.now()<2250?'BOOTING':'READY'}));
  let checks=0;
  const result=await wakeWindows(()=>++checks===1?unavailable():ready,io);
  assert.equal(result,ready);
  assert.equal(checks,2);
  assert.equal(io.starts(),1);
});

test('Windows recovery waits for the prior session and starts only after retirement', async()=>{
  const io=simulated(()=>({Phase:io.now()<1500?'RECOVERING':'RECOVERED'}));
  let checks=0;
  assert.equal(await wakeWindows(()=>++checks<2?unavailable():ready,io),ready);
  assert.equal(io.starts(),1);
});

test('an unresolved Windows session is fenced before another submission', async()=>{
  const io=simulated(()=>({Phase:'BLOCKED'}));
  await assert.rejects(wakeWindows(()=>ready,io),{code:'WINDOWS_LIFECYCLE_FENCED'});
  assert.equal(io.starts(),0);
});

test('R1 identity failures after READY always fail closed', async()=>{
  const io=simulated(()=>({Phase:'READY'}));
  const reject=()=>{throw Object.assign(new Error('SERVER_IDENTITY_MISMATCH'),{code:'SERVER_IDENTITY_MISMATCH'});};
  await assert.rejects(wakeWindows(reject,io),{code:'SERVER_IDENTITY_MISMATCH'});
  assert.equal(io.starts(),0);
});

test('the Windows wake client refuses a different scope and never sends fresh work on startup timeout', async()=>{
  const io=simulated(()=>null,1000);
  await assert.rejects(wakeWindows(()=>({...ready,scope:'linux-dev'}),io),{code:'SERVICE_SCOPE'});
  await assert.rejects(wakeWindows(unavailable,io),{code:'WINDOWS_WAKE_DEADLINE',diagnostic:{platform:'windows',stage:'BEFORE_SUBMIT',delivery:'NONE'}});
  assert.equal(io.starts(),1);
});

test('a protected recovery hint requests the fixed task once and sends no business request',async()=>{
  const io=simulated(()=>io.now()<750
    ?{Phase:'RECOVERY_PENDING',PersistentRuntime:true,Invocation:'old'}
    :io.now()<1500
      ?{Phase:'RECOVERING',PersistentRuntime:true,Invocation:'new'}
      :{Phase:'RECOVERED',PersistentRuntime:true,Invocation:'new',Continued:true});
  let read=0;
  await assert.rejects(wakeWindows(()=>{read++;return ready;},io),{code:'WINDOWS_RUNTIME_RECOVERY_COMPLETE'});
  assert.equal(io.starts(),1);
  assert.equal(read,0);
});

test('a second pending result ends the request without issuing another recovery trigger',async()=>{
  const io=simulated(()=>({Phase:'RECOVERY_PENDING',PersistentRuntime:true,Invocation:io.now()?'new':'old'}));
  await assert.rejects(wakeWindows(()=>ready,io),{code:'WINDOWS_RUNTIME_RECOVERY_PENDING'});
  assert.equal(io.starts(),1);
});

test('legacy pending and terminal blocked states cannot trigger a start',async()=>{
  for(const phase of ['RECOVERY_PENDING','BLOCKED']){
    const io=simulated(()=>({Phase:phase,PersistentRuntime:phase==='BLOCKED'}));
    await assert.rejects(wakeWindows(()=>ready,io),{code:'WINDOWS_LIFECYCLE_FENCED'});
    assert.equal(io.starts(),0);
  }
});

test('a prior Reset receipt cannot prevent a new cold start',async()=>{
  const io=simulated(()=>io.now()<1500
    ?{Phase:'RESET_DONE',PersistentRuntime:true,Invocation:'old'}
    :{Phase:'READY',PersistentRuntime:true,Invocation:'new'});
  assert.equal(await wakeWindows(()=>io.now()<1500?unavailable():ready,io),ready);
  assert.equal(io.starts(),1);
});
