// Offline release consistency. Reads source bytes only, no channel or privileged actions.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
const bytes=f=>readFileSync(new URL('../'+f,import.meta.url));
const src=f=>bytes(f).toString('utf8').replaceAll('\r\n','\n');
const sha=b=>createHash('sha256').update(b).digest();
const win=src('deploy/maint-window.ps1'), client=src('deploy/maint-v2.ps1');
const api=src('native/MaintStatus.cs'), guest=src('guest/maint_status.py');
const install=src('guest/maint_switch.py'), policy=src('guest/maint_permit.py');
test('all staged inputs match reviewed bytes and Guest pins',()=>{
  const inputs=[...win.matchAll(/CopyPinned "\$repo\\([^"]+)" "[^"]+" '([0-9A-F]{64})'/g)];
  assert.equal(inputs.length,16);
  const pins=JSON.parse(install.match(/PINS = (\{[\s\S]+?\n\})/)[1]);
  assert.equal(Object.keys(pins).length,11);
  for(const [,file,hash] of inputs){
    const name=file.replaceAll('\\','/');
    assert.equal(sha(bytes(name)).toString('hex'),hash.toLowerCase(),name);
    if(name in pins)assert.equal(pins[name],hash.toLowerCase());
  }
  for(const name in pins)assert.equal(sha(bytes(name)).toString('hex'),pins[name]);
});
test('exact service image and target are shared',()=>{
  const names=[...guest.match(/^FILES = (.+)$/m)[1].matchAll(/'([^']+)'/g)].map(m=>m[1]);
  assert.equal(names.length,3);
  const image=sha(Buffer.concat(names.map(n=>sha(bytes('guest/'+n))))).toString('hex');
  for(const source of [client,install])assert.ok(source.includes(image));
  const target=guest.match(/PIN = dict\(([\s\S]*?)\)/)[1];
  assert.equal([...target.matchAll(/'([a-f0-9-]{36})'/g)].filter(m=>api.includes(m[1])).length,4);
  for(const v of ['VH3-MAINT-2','vh3-maint-host','verifyInstallation','maintenanceStatus']){
    assert.ok(policy.includes(v) && api.includes(v));
  }
  assert.match(api,/count==16/);
  for(const k of ['expectedBoot','requestId','permitId','principal','deadlineUtc','target','op','protocol']){
    assert.ok(policy.includes(k) && api.includes('"'+k+'"'));
  }
});
test('no task dispatch, legacy query or control-plane fault path',()=>{
  assert.equal((win.match(/Invoke-VhMaintenanceV2 -Boot/g)||[]).length,2);
  assert.doesNotMatch(win+client,/\.Kill\(|Start-Service|Restart-Service|49921.*Query|\.ER2\.Status|[sS]top-VM\b|New-VM\b|Set-VM\b/);
  assert.doesNotMatch(install,/systemctl','restart','vh3-(agent|supervisor)|(?<!sqlite3)\.connect\(|socket\.create_connection\(/);
  assert.match(install,/policy\.revoke\(key,\*args\)/);
  assert.ok(install.indexOf("policy.revoke(key,*args)")<install.indexOf("run('systemctl','poweroff')"));
  assert.ok(win.indexOf('QuietDb\n TaskPermission')<win.indexOf('Mode Linux demand'));
});
test('first provision is exclusive and absent on normal restart',()=>{
  const init=src('guest/maint_init.py');
  assert.ok(init.includes(sha(bytes('guest/maint-audit.sql')).toString('hex')));
  assert.match(init,/path.open\('xb'\)/);
  assert.doesNotMatch(src('guest/vh3-maint-permit.conf'),/ExecStartPre/);
  assert.match(policy,/\?mode=rw/);
  assert.doesNotMatch(install,/put\(FIRST|put\(init|POL\.mkdir|DROP\.mkdir/);
  assert.ok(install.includes('not audit(old)') && install.includes('STORE_CHANGED'));
});

test('service restart, staged handoff and rollback are explicit',()=>{
  assert.match(win,/\$verifiedInstance -ne \$firstInstance/);
  assert.match(install,/before == snapshot\(True\)/);
  assert.match(install,/rollback\(before\)/);
  assert.match(guest,/maint_permit\.inspect_store\(\)/);
  assert.match(install,/policy\.revoke\(spare\['permitId'\]/);
  assert.ok(win.includes('permit-02') && client.includes('permit-02'));
  assert.match(install,/tasks.issue_local\('[0-9a-f]{64}',24,900\)/);
});

test('automatic progress binds the recovered baseline, boot and session with no GUI dependency',()=>{
  assert.doesNotMatch(win,/BootPrompt|ShowDialog|\.Popup\(|Windows\.Forms|Read-Host/);
  assert.doesNotMatch(install,/\binput\(/);
  const phases=['CHECKED','VERIFY','VERIFIED','STATUS','PERSISTED','INSTALLED','COMPLETE'];
  assert.deepEqual([...win.matchAll(/^ Milestone ([A-Z]+) \d+$/gm)].map(m=>m[1]),phases);
  for(const phase of phases)assert.ok(install.includes("'"+phase+"'"));
  for(const v of ['VH3-PERMIT/2/','deadlineUtc','requestId','baseline','boot','phase']){
    assert.ok(install.includes(v) && win.includes(v));
  }
  assert.ok(win.includes('Sent -ne 0') && win.includes("Stage -cne 'connect'"));
  assert.ok(win.includes('CloseProof\n WaitOff') && win.includes('if($script:registered)'));
  assert.ok(install.indexOf("gate(grant,'CHECKED'")<install.indexOf('BACK.mkdir'));
  assert.ok(install.indexOf("else 'PERSISTED'")<install.indexOf('task = install_task()'));
  assert.match(install,/peer\[0\] == socket.VMADDR_CID_HOST/);
  assert.ok(install.includes('socket.VMADDR_CID_ANY,49923') && src('native/Er3Proof.cs').includes('0000c303-'));
});
test('restore only after original NO_BOOT, rollback and legacy proof, with no task dispatch',()=>{
  const restore=src('deploy/permit-restore.ps1');
  assert.doesNotMatch(restore,/Start-VM|Start-Service|Stop-VM|\.Kill\(|Invoke-VhMaintenanceV2/);
  const seq=['NO_BOOT','SaveText $once','Use-MaintPermit','LEGACY_VERIFIED','InitiateShutdown','WaitOff 150','Remove-VMDvdDrive','Mode Linux demand','RESTORED vm=Off'];
  let index=-1;
  for(const n of seq){const i=restore.indexOf(n);assert.ok(i>index,n);index=i}
  assert.ok(restore.includes('Force=$false') && restore.includes('priorV2Queries=0'));
  const image=sha(Buffer.concat(['er2_status.py','c1_probe.py'].map(n=>sha(bytes('guest/'+n))))).toString('hex');
  assert.ok(restore.includes(image));
  assert.ok(restore.includes(sha(bytes('native/Er2Status.cs')).toString('hex').toUpperCase()));
  assert.ok(restore.includes(install.match(/PREVIOUS = '([^']+)'/)[1]));
});
