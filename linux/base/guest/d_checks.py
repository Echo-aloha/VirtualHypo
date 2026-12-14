"""Local boot checks. Negative cases never touch the live ledger or an existing job."""
import sys
sys.path.insert(0,'/usr/local/lib/vh3d')
import os
import socket
import sqlite3
import subprocess
import tempfile
from d_model import (ROOT,WORK,CONF,Store,initialize,durable,encode,Refusal,need,uid,Path,digest)
import d_runner as runner
import c1_probe as wire

def check_launch():
    """Exercise the real task boundary without a project, grant or ledger entry."""
    import json
    import select
    import time
    need(runner.root_ok() and runner.zero(), 'PROBE_BUSY')
    ping = ['/usr/bin/busctl','--system','--timeout=1s','--quiet','--auto-start=no','call',
            'org.freedesktop.systemd1','/org/freedesktop/systemd1','org.freedesktop.DBus.Peer','Ping']
    if subprocess.run(ping).returncode:
        # One bounded start, never restart a healthy bus or reset systemd's limits.
        subprocess.run(['/usr/bin/systemctl','start','--no-block','dbus.socket','dbus.service'],
                       check=True,timeout=2)
        time.sleep(.3)
        need(subprocess.run(ping).returncode==0,'SYSTEM_BUS')
    unit='vh3probe'+uid()+'.service'
    group=runner.CG/unit
    program="""import os,sys,time,json
child=os.fork()
if not child:
    time.sleep(12)
    os._exit(1)
print(json.dumps(dict(pid=os.getpid(),uid=os.getuid(),gid=os.getgid(),groups=os.getgroups(),
    invocation=os.environ['INVOCATION_ID'],exe=sys.executable,child=child)),flush=True)
os.read(0,1)
"""
    with tempfile.TemporaryDirectory(prefix='probe-',dir=WORK) as name:
        job=Path(name)
        job.chmod(0o711)
        (job/'build').mkdir(mode=0o700)
        args=['/usr/bin/systemd-run','--quiet','--wait','--pipe','--collect','--service-type=exec',
              '--unit='+unit,'--slice=vh3tasks.slice','--working-directory='+name]
        for prop in runner.properties(dict(version=2,resourceProfile='dev'),job):
            args.extend(['--property',prop])
        args.extend(['--property','RuntimeMaxSec=5s','/usr/bin/python3','-I','-B','-c',program])
        with subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE) as proc:
            try:
                if not select.select([proc.stdout],[],[],3)[0]:
                    proc.kill()
                    raise Refusal('PROBE_DEADLINE')
                line=proc.stdout.readline(513)
                need(line.endswith(b'\n'),'SYSTEMD_RUN')
                gate=json.loads(line)
                proof=runner.observe(gate,group,'dev')
                need(str(gate['child']) in (group/'cgroup.procs').read_text().split(),'PROBE_CHILD')
            finally:
                proc.stdin.close()
            try:
                need(proc.wait(timeout=4)==0,'PROBE_EXIT')
            except subprocess.TimeoutExpired:
                proc.kill()
                raise Refusal('PROBE_DEADLINE')
        for _ in range(40):
            if runner.zero() and not group.exists():
                break
            time.sleep(.025)
        need(runner.zero() and not group.exists(),'PROBE_CLEANUP')
    need(not job.exists(),'PROBE_WORKSPACE')
    print('VH3_READY',proof['uid'],proof['gid'],proof['limits'],'child reaped, cgroup empty',flush=True)

def check():
    pin = wire.decode((CONF/'binding.json').read_bytes())
    need(wire.network()['offline'] and runner.root_ok() and runner.zero(),'OFFLINE')
    need(os.readlink('/etc/systemd/system/virtualhypo-agent.service') == '/dev/null' and
         not os.path.lexists('/etc/systemd/system/multi-user.target.wants/vh-c1-probe.service') and
         not any(Path('/var/lib/virtualhypo/work').iterdir()),'LEGACY')
    need({'cpu','memory','pids'} <= set((runner.CG/'cgroup.controllers').read_text().split()) or
         all((runner.CG/x).is_file() for x in ('cpu.max','memory.max','pids.max')),'CONTROL')
    sudo = Path('/usr/bin/sudo')
    need(sudo.is_file(),'SUDO_UNAVAILABLE')

    p = subprocess.run([str(sudo),'-n','-l','-U','vh3task'],capture_output=True,
                       env={'LANG':'C','PATH':'/usr/sbin:/usr/bin:/sbin:/bin'},timeout=4)
    # sudo -l -U reports whether listing succeeded. Only an explicit denial for this user is admissible.
    host = socket.gethostname().split('.',1)[0].encode('ascii')
    denial = b'User vh3task is not allowed to run sudo on ' + host + b'.'
    exact = bool(host) and p.stdout.strip() == denial and not p.stderr.strip()
    print('VH3_SUDO_LIST',p.returncode,'exactDenial',exact,'stderrBytes',len(p.stderr),flush=True)
    need(p.returncode == 0 and exact,'SUDO_POLICY')
    sudo_check = 'EXPLICIT_DENIAL'
    status = {'oldAgentMasked':True,'c1Disabled':True,'sudo':False,'sudoCheck':sudo_check,
              'systemd':subprocess.check_output(['/usr/bin/systemctl','--version'],text=True).splitlines()[0]}
    check_launch()
    if (ROOT/'checks.json').exists():
        return
    with tempfile.TemporaryDirectory(dir=ROOT) as name:
        scratch = Path(name)
        for mode in ('missing','corrupt','wrongBinding','wrongHead','uncertain'):
            d = scratch/mode
            d.mkdir()
            instance = uid()
            if mode != 'missing':
                initialize(d,pin,instance)
            if mode == 'corrupt':
                (d/'receipts.db').write_bytes(b'isolated fixture only')
            if mode == 'wrongHead':
                durable(d/'head',b'[]')
            if mode == 'uncertain':
                st = Store(d,pin,instance)
                a = uid()
                st.add(a,'intent',{'at':1})
                st.db.close()
                st = Store(d,pin,instance)
                need(st.unresolved() == a,'MISSING_FENCE')
                st.db.close()
                status[mode] = 'OCCUPIED'
                continue
            try:
                Store(d,{} if mode == 'wrongBinding' else pin,instance)
            except (OSError,sqlite3.DatabaseError,Refusal):
                status[mode] = 'REFUSED'
            else:
                raise RuntimeError('negative store accepted')
    need(not any(WORK.iterdir()),'UNKNOWN_WORK')
    a = uid()
    work = WORK/a
    work.mkdir()
    alias = work/'fixture'
    alias.symlink_to('nonexistent-test-target')
    st = work.lstat()
    proof = runner.cleanup({'attemptId':a},[st.st_dev,st.st_ino],{'cleanupOpId':uid()},
                           dict(resultDigest=digest({'exitCode':0}),manifestDigest=digest([]),zero=True))
    need(proof['success'] is False and proof['error'] == 'UNSAFE_OBJECT' and alias.is_symlink(),'CLEANUP_FIXTURE')
    status['negativeCleanup'] = proof
    # Only the known fixture, after preserving its negative evidence. Never remove an unknown object.
    alias.unlink()
    work.rmdir()
    durable(ROOT/'checks.json',encode(status))

if __name__ == '__main__':
    check()
