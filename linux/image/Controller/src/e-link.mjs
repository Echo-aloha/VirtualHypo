// One in-flight authenticated conversation per worker. No listener or VM selection.
import net from 'node:net';
import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import {requireThat as need} from './task-model.mjs';
import {packLocal} from './e-profile.mjs';
import {setTimeout as wait} from 'node:timers/promises';

export function adapter(key,installation,owner){
  need(key.length===32,'ADAPTER_KEY');
  const endpoint='\\\\.\\pipe\\VirtualHypoV3.E1.'+installation;
  const sign=x=>createHmac('sha256',key).update(x,'ascii').digest('hex');
  const verify=(x,mac)=>need(/^[0-9a-f]{64}$/.test(mac)&&timingSafeEqual(Buffer.from(sign(x)),Buffer.from(mac)),'ADAPTER_AUTH','AUTH');
  return async function exchange(q){
    const id=randomUUID();
    const body=packLocal({id,pid:process.pid,owner,q});
    const deadline=q.deadlineUtc+(q.rpcBudgetMs??0);
    for(let n=0;n<10;n++){
      let connected=false;
      try{
        return await new Promise((resolve,reject)=>{
          const socket=net.createConnection(endpoint);
          let buf='',stage=0,done=false;
          const finish=(err,val)=>{
            if(done)return;
            done=true;clearTimeout(timer);socket.destroy();
            if(err)reject(err);else resolve(val);
          };
          const timer=setTimeout(()=>finish(Object.assign(Error('DEADLINE'),{code:'DEADLINE'})),Math.max(1,deadline-Date.now()));
          socket.on('error',finish);
          socket.once('close',()=>finish(Error('ADAPTER_CLOSED')));
          socket.once('connect',()=>{connected=true;socket.write(id+'\n');});
          socket.on('data',bytes=>{
            try{
              buf+=bytes.toString('latin1');
              need(buf.length<=(q.op==='projectV2'?600000:60000),'IPC_SIZE');
              if(!buf.includes('\n'))return;
              need(buf.endsWith('\n')&&buf.indexOf('\n')===buf.length-1,'IPC_FRAME');
              const [data,mac,...more]=buf.slice(0,-1).split(' ');
              buf='';
              need(!more.length && typeof mac==='string','IPC_FRAME');
              if(!stage){
                need(/^[a-f0-9]{32}$/.test(data),'CHALLENGE');
                verify('server/'+id+'/'+data,mac);
                need(Date.now()<q.deadlineUtc,'DEADLINE');
                socket.write(body+' '+sign('worker/'+data+'/'+body)+'\n');
                stage=1;
              }else{
                verify('reply/'+id+'/'+data,mac);
                // PowerShell uses a different key order. MAC covers its exact bytes.
                need(Buffer.from(data,'base64').toString('base64')===data,'IPC_ENCODING');
                finish(null,JSON.parse(Buffer.from(data,'base64').toString('utf8')));
              }
            }catch(e){finish(e);}
          });
        });
      }catch(e){
        if(connected || !['EBUSY','ENOENT'].includes(e.code)||Date.now()+100>=deadline)throw e;
        await wait(80);
      }
    }
    throw Error('ADAPTER_UNAVAILABLE');
  };
}
