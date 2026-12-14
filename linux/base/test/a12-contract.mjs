// Ordinary, offline contract check. Does not import the launcher or connect to SCM.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8').replaceAll('\r\n','\n');
const script=read('deploy/a12-window.ps1');
test('only initial nodeStatus requests can wake services',()=>{
  assert.deepEqual([...script.matchAll(/Ask (wake_\w+)/g)].map(m=>m[1]),['wake_windows','wake_linux']);
  assert.match(script,/\$answers=\[IO.StreamReader\]::new\(\$pipe,\$utf\)/);
  assert.match(script,/\$back.AutoFlush=\$true/);
  assert.match(script,/readReply\(reply.stdout,requestId,op,platform,'OS_PIPE'\)/);
  assert.doesNotMatch(script,/Start-Service|Restart-Service|Start-VM|Set-VM|Stop-VM|Stop-Service|Start-ScheduledTask/i);
  assert.equal(script.match(/\.Kill\(/g)?.length,1);
  const cut=script.indexOf('$held.Kill()');
  assert.ok(cut>script.indexOf('SaveText $once $RunId') && script.indexOf('SaveText $once $RunId')>0);
  assert.doesNotMatch(script.slice(cut),/Ask wake_/);
  assert.equal(script.match(/new DatabaseSync\(.+readOnly:true/g)?.length,4);
});
test('maintenance decisions persist only one allow per request and per grant',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec(read('guest/maint-audit.sql'));
    const log=db.prepare('INSERT INTO decisions VALUES(?,?,?,?,?,?)');
    const row=(g,r,d)=>log.run(1,'fixture',g,r,'maintenanceStatus',d);
    row('a','x','ALLOW');
    assert.throws(()=>row('a','y','ALLOW'),/UNIQUE/);
    assert.throws(()=>row('b','x','ALLOW'),/UNIQUE/);
    row('a','x','CONSUMED');
    row('a','x','CONSUMED');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM decisions').get().n,3);
  }finally{db.close();}
});
test('authenticated decision precedes operation and never falls back to v1',()=>{
  const code=read('guest/maint_status.py');
  const auth=code.indexOf('q = wire.unpack('),permit=code.indexOf('maint_permit.authorize(');
  assert.ok(auth>0 && permit>auth && code.indexOf('net = wire.network()')>permit);
  assert.doesNotMatch(code,/VH3-MAINT-1|\.publish\(/);
  assert.match(read('native/MaintStatus.cs'),/VH3-MAINT-2/);
});
