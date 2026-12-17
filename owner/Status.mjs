// Launched only for an owner status check. No write connection or background worker.
import {DatabaseSync} from 'node:sqlite';
import {existsSync,lstatSync,readFileSync,realpathSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';

function plain(file){
  const stat=lstatSync(file);
  if(!stat.isFile()||stat.nlink!==1||realpathSync.native(file).toLowerCase()!==file.toLowerCase())throw Error('UNSAFE_EVIDENCE');
}
function json(file){plain(file);return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));}
function query(file,offline,read){
  plain(file);
  const sidecar=()=>['-wal','-shm','-journal'].some(ext=>existsSync(file+ext));
  if(offline&&sidecar())throw Error('SETTLEMENT_PENDING');
  const db=new DatabaseSync(offline?pathToFileURL(file).href+'?mode=ro&immutable=1':file,{readOnly:true,timeout:200});
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY');
    const state=read(sql=>db.prepare(sql).get());
    if(offline&&sidecar())throw Error('SETTLEMENT_CHANGED');
    return state;
  }finally{db.close();}
}

export function inspect(site,offline){
  const counts=[];
  for(const [role,root] of [['windows',site.windowsData],['linux',site.linuxData]]){
    const node=path.join(root,'state');
    const jobs=query(path.join(node,'jobs.sqlite'),offline,one=>one(
      "SELECT eligibility, power, (SELECT count(*) FROM active_slot) slots,"+
      " (SELECT count(*) FROM jobs WHERE phase<>'CLOSED') pending,"+
      " (SELECT count(*) FROM jobs WHERE phase IN ('QUEUED','CLAIMED','PREPARING','RUN_INTENT','AWAIT_RESULT')) running"+
      " FROM node_state WHERE singleton=1"));
    if(!jobs)throw Error('NO_NODE');
    // A historical archive is never an outstanding current session.
    const live=role==='windows'?'1':"json_type(meta,'$.session') IS NOT NULL";
    const spool=query(path.join(node,'project-v2.sqlite'),offline,one=>one(
      "SELECT count(*) AS remaining FROM uploads WHERE phase<>'RELEASED' AND "+live));
    counts.push({role,...jobs,...spool});
  }
  const [windows,linux]=counts;
  if(counts.some(x=>['QUARANTINED','MAINTENANCE'].includes(x.eligibility)))return 'RECOVERY_REQUIRED';
  const w=site.windowsData,guard=path.join(w,'security','automatic');
  const report=json(site.windowsStatus);
  const waiting=report.Phase==='CAPACITY_WAIT';
  const last=waiting?report.Retirement:report;
  if(waiting && (!last || report.Reason!=='HANDOFF_CAPACITY'||report.Power!=='Off'||
      report.PersistentRuntime!==true||report.Dispatchable!==false||last.PersistentRuntime!==true||
      !site.windowsVm||report.VmId?.toLowerCase()!==site.windowsVm.toLowerCase()||last.VmId!==report.VmId||
      !/^[a-f0-9]{32}$/.test(report.Invocation)||!/^[a-f0-9]{32}$/.test(last.Invocation)||
      report.Invocation===last.Invocation||last.Continued||last.Controller!=='Stopped'||last.Adapter!=='Stopped'))
    return 'RECOVERY_REQUIRED';
  if(last.Phase==='BLOCKED'||last.Phase==='RECOVERY_PENDING')return 'RECOVERY_REQUIRED';
  if(!offline)return counts.some(x=>x.running)?'CANCELLING':'DRAINING';
  if(counts.some(x=>x.slots||x.pending||x.remaining))return 'RECOVERY_REQUIRED';
  // The last job's verdict and successful session retirement are independent.
  // An unused persistent session publishes two explicit nulls, never a job verdict.
  const unused=last.PersistentRuntime===true&&last.JobId===null&&last.Verdict===null;
  const authority=query(path.join(w,'security','ledger','authority.sqlite'),true,one=>{
    const row=one('SELECT h.generation,h.admission,s.state FROM host_state h JOIN session s ON s.generation=h.generation');
    if(waiting && (!row||!/^[a-f0-9]{32}$/.test(last.SessionId)||
       one('SELECT s.sessionId FROM host_state h JOIN session s ON s.generation=h.generation')?.sessionId!==last.SessionId))
      return null;
    if(unused&&one('SELECT 1 FROM consumed c JOIN host_state h ON h.generation=c.generation LIMIT 1'))return null;
    return row;
  });
  const settled=unused||['PASSED','FAILED','CANCELLED','TIMED_OUT'].includes(last.Verdict);
  const l=query(path.join(site.linuxData,'state','authority.sqlite'),true,one=>{
    // The Controller creates this table only on the first recovery reservation.
    const exists=one("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='linux_recovery_reservation'");
    const reservations=exists?'(SELECT count(*) FROM linux_recovery_reservation WHERE released=0)':'0';
    return one("SELECT epoch, pending IS NOT NULL AS pending, json_extract(stable,'$.data.controllerEpoch') AS checkpoint, "+
      reservations+' AS reservations FROM authority WHERE k=1');
  });
  const marked=['active.json','package-acceptance-window.json','package-acceptance-claimed.json',
    'storage-first-start.json','package-preserving-plan.json'].some(s=>existsSync(path.join(guard,s)))||
    existsSync(path.join(w,'security','business.json'))||
    ['pending.json','power.pending','stop'].some(s=>existsSync(path.join(site.linuxData,'../admin/dev-a1',s)))||
    ['dev.pause','dev.gui-hold'].some(s=>existsSync(path.join(site.linuxData,'config',s)));
  const runtime=json(path.join(guard,'runtime.json'));
  if(waiting && (!last.EnvironmentId||!last.RuntimeFileId||!last.RuntimeVhdId||!Number.isSafeInteger(last.Generation)||last.Generation<1||
     runtime.SessionId!==null||runtime.VmId!==last.VmId||runtime.EnvironmentId!==last.EnvironmentId||
     runtime.FileId!==last.RuntimeFileId||runtime.VhdId?.toLowerCase()!==last.RuntimeVhdId.toLowerCase()||
     windows.power!=='OFF'||windows.eligibility!=='CLOSED'))return 'RECOVERY_REQUIRED';
  if(marked||authority?.state!=='RETIRED'||authority.admission!=='CLOSED'||authority.generation!==last.Generation||
    last.Phase!=='RECOVERED'||last.Power!=='Off'||last.G1!=='PASS'||last.G3!=='PASS'||!settled||last.Dispatchable!==false||
    runtime.Phase!=='REUSABLE'||linux.eligibility!=='CLOSED'||linux.power!=='OFF'||
    !l||l.epoch!==l.checkpoint||l.pending!==0||l.reservations!==0)return 'RECOVERY_REQUIRED';
  return 'STOPPED';
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const site=json(path.join(import.meta.dirname,'site.json'));
    console.log(inspect(site,process.argv[2]==='offline'));
  }catch{console.log('UNVERIFIED');}
}
