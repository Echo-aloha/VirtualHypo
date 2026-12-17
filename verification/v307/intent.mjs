// Controller class bodies with synthetic scheduler storage and guest observations.
// Stop at the intent boundary; there is no execution transport in this lab.
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
const text=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
for(const role of ['linux','windows']){
 const root=role==='linux'?'linux/image/Controller':'windows/image';
 const file=text(root+'/src/scheduler.mjs');
 const body=file.slice(file.indexOf('const preflight')).replace('export class Scheduler','class Scheduler');
 for(const kind of ['ready','drain','replacement','revoked','fenced']){
   let ms=0,stamped=-1,observations=0,intents=0,allowed=true;
   const {promise,resolve,reject}=Promise.withResolvers();
   const cls=runInNewContext(body+'\nScheduler',{
     performance:{now:()=>ms},wait:async n=>{ms+=n;if(kind==='revoked')allowed=false;},
     RecoveryManager:class{async startup(){}},requireThat:assert,setTimeout,clearTimeout
   });
   const slot={jobId:'job',workerClaimId:'w'};
   const view={slot:null,node:{eligibility:'READY'},queued:['job']};
   const timer=setTimeout(()=>reject(Error('scheduler deadline')),2500);
   const observe=()=>{stamped=ms};
   const store={
     inspect:()=>view,observeLinux:observe,observeWindows:observe,
     claim(){view.slot=slot;view.queued=[];return slot},
     prepare(){},readInput(){return {request:{version:2}}},
     intent(){intents++;assert(allowed);assert.equal(ms,stamped);throw Error('INTENT_OBSERVED')}
   };
   const rpc=async op=>{
     assert.equal(op,'hello');
     observations++;
     return {identity:{agentInstanceId:'a',bootId:kind==='replacement'&&ms>0?'restarted':'b'},observation:{}};
   };
   Object.assign(rpc,{live:true,platform:role,upload:async()=>{},
     handoff(){if(kind==='fenced')throw Object.assign(Error('HANDOFF_FENCED'),{code:'HANDOFF_FENCED'});
       return kind==='ready'||ms>=60000?'OK':'CAPACITY';},
     block:resolve});
   const scheduler=new cls(store,rpc,undefined,()=>allowed);
   await scheduler.start(e=>resolve(e.message));
   const outcome=await promise;
   clearTimeout(timer);
   assert.equal(outcome,({ready:'INTENT_OBSERVED',drain:'INTENT_OBSERVED',replacement:'SESSION_CHANGED',
     revoked:'UPLOAD_UNRESOLVED',fenced:'HANDOFF_FENCED'})[kind]);
   assert.equal(intents,Number(['ready','drain'].includes(kind)));
   if(kind==='drain'){assert(ms>=60000);assert.equal(observations,3)}
   console.log('PASS',role,kind,{ms,observations,intents,outcome});
 }
}
const win=text('windows/image/src/windows-business.mjs');
const loop=win.slice(win.indexOf('  rpc.onIdle='),win.indexOf('  rpc.currentOnly='));
for(const mode of ['normal','offer','transfer','unhealthy','incomplete','paused']){
 let publications=0;
 const rpc={};
 runInNewContext('let deliveryPending=true,released=false;\n'+loop,{
   rpc,token:'a',link:()=>1,ownerEnabled:()=>mode!=='paused',streamsValid:()=>true,
   offers:{size:mode==='offer'?1:0},transport:{activeTransfers:()=>mode==='transfer'},
   observe:()=>({state:mode==='unhealthy'?'FAULT':'GUEST_AUTHENTICATED',agentInstanceId:1}),
   installed:{agentInstanceId:1},delivered:()=>mode!=='incomplete',store:{inspect:()=>({})},projects:{},
   handoff:()=>{publications++;return 'OK'}
 });
 await rpc.onIdle();await rpc.onIdle();assert.equal(publications,Number(mode==='normal'));
}
console.log('PASS Windows idle publication after delivery only, no duplicate publication');
