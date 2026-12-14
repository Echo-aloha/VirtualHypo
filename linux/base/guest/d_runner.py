"""Privileged, non-networked supervision. Never interpret user code or supplied shell fragments."""
import os
import selectors
import shutil
import subprocess
import time
from d_model import (WORK, SESSION, TASK, APP, Refusal, Path, stat, json, base64, sha,
                     now, encode, digest, need, valid, uid)

CG = Path('/sys/fs/cgroup/vh3tasks.slice')
PROPS = (
    'User=vh3task','Group=vh3task','NoNewPrivileges=yes','CapabilityBoundingSet=',
    'AmbientCapabilities=', 'UMask=0077','PrivateNetwork=yes','PrivateDevices=yes',
    'TemporaryFileSystem=/tmp:ro /var/tmp:ro /dev/shm:ro','RemoveIPC=yes','ProtectHome=yes','ProtectSystem=strict','ProtectControlGroups=yes',
    'ProtectKernelTunables=yes','ProtectKernelModules=yes','ProtectKernelLogs=yes',
    'ProtectClock=yes','ProtectProc=invisible','RestrictNamespaces=yes','RestrictSUIDSGID=yes',
    'RestrictRealtime=yes','LockPersonality=yes','SystemCallArchitectures=native',
    'SystemCallFilter=~@network-io @mount @reboot @swap @raw-io @privileged @debug @module @keyring',
    'SystemCallErrorNumber=EPERM','RestrictAddressFamilies=AF_UNIX','IPAddressDeny=any',
    'InaccessiblePaths=-/etc/vh3d -/etc/virtualhypo-c1 -/var/lib/vh3receipts -/run/vh3d -/run/credentials -/opt/virtualhypo -/var/lib/virtualhypo',
    'CPUQuota=100%','MemoryMax=256M','MemorySwapMax=0','TasksMax=24','LimitNOFILE=64',
    'LimitCORE=0','LimitFSIZE=2097152','KillMode=control-group','TimeoutStopSec=2s',
    'Restart=no','OOMPolicy=kill','KeyringMode=private'
)

# The immutable, noexec work mount accounts for 32 MiB. Scratch is
# per-unit tmpfs and goes away with the last process in its namespace.
CAPS = {'project':(1,256,24,0), 'dev':(1,512,48,32), 'build':(2,1024,64,96)}

def properties(spec,job):
    cpu,mem,tasks,tmp = CAPS[spec.get('resourceProfile','project')]
    for prop in PROPS:
        if prop.startswith('CPUQuota='):
            prop = f'CPUQuota={100*cpu}%'
        elif prop.startswith('MemoryMax='):
            prop = f'MemoryMax={mem}M'
        elif prop.startswith('TasksMax='):
            prop = f'TasksMax={tasks}'
        elif spec['version']==2 and prop.startswith('LimitFSIZE='):
            prop = 'LimitFSIZE=16777216' if tmp else 'LimitFSIZE=4194304'
        elif tmp and prop.startswith('TemporaryFileSystem='):
            mode = 'exec' if spec['resourceProfile']=='build' else 'noexec'
            prop += f' {job}/build:rw,{mode},nodev,nosuid,size={tmp}M,nr_inodes=4096,mode=0700,uid={TASK},gid={TASK}'
        yield prop

def zero():
    return 'populated 0' in (CG/'cgroup.events').read_text().splitlines()

def root_ok():
    st = WORK.lstat()
    return (stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022 and
            WORK.is_mount() and shutil.disk_usage(WORK).total <= 32*1024**2 and
            shutil.rmtree.avoids_symlink_attacks)

def write_new(path, data):
    with path.open('xb') as file:
        os.fchmod(file.fileno(),0o444)
        file.write(data)

def stage(attempt, spec, content):
    need(valid(attempt) and root_ok() and zero() and not any(WORK.iterdir()), 'WORK_ROOT')
    job = WORK/attempt
    job.mkdir(mode=0o700)
    (job/'src').mkdir()
    if spec['version']==2:
        content.materialize(job/'src')
    else:
        for rel, raw in content.items():
            dest = job/'src'/rel
            dest.parent.mkdir(parents=True,exist_ok=True)
            write_new(dest,raw)
    for parent,_,_ in os.walk(job/'src'):
        os.chmod(parent,0o555)
    keys = ['entrypoint','arguments','version']
    if 'language' in spec:
        keys += ['language','resourceProfile']
        (job/'build').mkdir(mode=0o700)
    write_new(job/'launch.json',encode({k:spec[k] for k in keys}))
    for leaf in ('home','tmp','env','out'):
        p = job/leaf
        p.mkdir(mode=0o700)
        os.chown(p,TASK,TASK)
    job.chmod(0o711)
    st = job.lstat()
    return job, [st.st_dev, st.st_ino]

def tree(job, identity):
    st = job.lstat()
    need(job.parent == WORK and valid(job.name) and root_ok() and
         stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and [st.st_dev,st.st_ino] == identity, 'ROOT_CHANGED')
    budget = 480
    launch = job/'launch.json'
    if os.path.lexists(launch):
        info = launch.lstat()
        need(stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1 and
             info.st_size<=8400 and not info.st_mode & 0o022,'UNSAFE_OBJECT')
        if json.loads(launch.read_bytes()).get('version')==2:
            budget = 3800
    count = 0
    stack = [(job,0)]
    while stack:
        p,depth = stack.pop()
        for item in p.iterdir():
            count += 1
            info = item.lstat()
            need(depth < 12 and count <= budget and info.st_dev == st.st_dev and
                 info.st_uid in (0,TASK), 'UNSAFE_TREE')
            if stat.S_ISDIR(info.st_mode):
                stack.append((item,depth+1))
            else:
                need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'UNSAFE_OBJECT')

def collect(job, paths, identity, project=False):
    tree(job,identity)
    if project:
        from project_store import archive
        return archive(job,paths,TASK)
    files, manifest, total = [], [], 0
    for path in paths:
        p = job/'out'/path
        if not p.exists():
            files.append(dict(path=path,missing=True))
            manifest.append(dict(path=path,status='MISSING'))
            continue
        st = p.lstat()
        need(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_uid == TASK and
             st.st_size <= 1536-total, 'ARTIFACT_LIMIT')
        with p.open('rb') as f:
            data = f.read(1537)
        total += len(data)
        need(len(data) == st.st_size and total <= 1536,'ARTIFACT_SIZE')
        meta = dict(path=path,size=len(data),sha256=sha(data))
        files.append(dict(**meta,content=base64.b64encode(data).decode()))
        manifest.append(dict(**meta,status='VERIFIED'))
    return files,manifest

def cleanup(b, workspace, intent, result):
    a = b['attemptId']
    need(valid(a),'ATTEMPT')
    r = dict(receiptVersion=1,receiptId=uid(),cleanupOpId=intent['cleanupOpId'],targetBinding=b,
             resultDigest=result['resultDigest'],manifestDigest=result['manifestDigest'],
             startedAt=now(),supervisorId=a,processesZero=False,workspaceRemoved=False,
             protectedRootVerified=False,success=False,error=None,source='LINUX_CGROUP_V2')
    try:
        need(zero() and result['zero'] and not (CG/('vh3job'+a+'.service')).exists(),'CGROUP')
        r['processesZero'] = True
        job = WORK/a
        tree(job,workspace)
        r['protectedRootVerified'] = True
        # The runner is already dead and its unit collected. Only this exact direct child is removable.
        fd = os.open(WORK,os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            shutil.rmtree(a,dir_fd=fd)
        finally:
            os.close(fd)
        need(not os.path.lexists(job) and root_ok() and zero(),'CLEANUP_CHECK')
        r['workspaceRemoved'] = r['success'] = True
    except (OSError,Refusal) as exc:
        r['error'] = str(exc) if isinstance(exc,Refusal) else 'WORKSPACE_ERROR'
    return dict(r,endedAt=now())

def observe(gate, group, profile='project'):
    pid = gate['pid']
    need(type(pid) is int and pid > 1 and gate['uid'] == gate['gid'] == TASK and
         set(gate['groups']) <= {TASK} and gate['exe'] == '/usr/bin/python3', 'IDENTITY')
    proc = Path('/proc')/str(pid)
    status = dict(line.split(':',1) for line in (proc/'status').read_text().splitlines() if ':' in line)
    need(all(status[k].split() == [str(TASK)]*4 for k in ('Uid','Gid')) and
         set(status['Groups'].split()) <= {str(TASK)} and int(status['CapEff'],16) == 0 and
         int(status['NoNewPrivs']) == 1 and int(status['Seccomp']) == 2,'TOKEN')
    need(str(pid) in (group/'cgroup.procs').read_text().splitlines() and not zero(),'SUPERVISION')
    limits = {p:(group/p).read_text().strip() for p in ('pids.max','memory.max','cpu.max')}
    cpu,mem,tasks,_ = CAPS[profile]
    need(limits=={'pids.max':str(tasks),'memory.max':str(mem*1048576),
                  'cpu.max':f'{cpu*100000} 100000'},'LIMITS')
    invocation = gate['invocation']
    need(len(invocation) == 32 and int(invocation,16) > 0,'INVOCATION')
    ticks = int((proc/'stat').read_text().rsplit(')',1)[1].split()[19])
    return dict(**gate,group=str(group),limits=limits,at=now(),noNewPrivileges=True,capEff=0,
                boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip(),startTicks=ticks)

def launch_record(a, proof, create=False):
    # A separate, create-only witness for the one-byte exec grant. Never infer exec from it alone.
    need(valid(a),'ATTEMPT')
    path = SESSION/('launch-'+a+'.json')
    data = encode(proof)
    if create:
        with path.open('xb') as out:
            os.fchmod(out.fileno(),0o600)
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        fd = os.open(SESSION,os.O_DIRECTORY|os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    st = path.lstat()
    need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1 and
         not st.st_mode & 0o077 and st.st_size == len(data) and path.read_bytes() == data,'LAUNCH_RECORD')
    return sha(data)

def output(data, total):
    # Bound even worst-case JSON escaping. Preserve the raw count separately.
    text = data.decode('utf-8','ignore')
    while len(encode(text)) > 1100:
        text = text[:-1]
    return dict(text=text,totalBytes=total,truncated=total > len(text.encode()))

def run(b, spec, raw, log, cancelled):
    a = b['attemptId']
    job,ident = stage(a,spec,raw)
    unit = 'vh3job'+a+'.service'
    group = CG/unit
    need(not group.exists(),'EXISTING_UNIT')
    log('decision',dict(unit=unit,workspace=ident,at=now()))
    args = ['/usr/bin/systemd-run','--quiet','--wait','--pipe','--collect','--service-type=exec',
            '--unit='+unit,'--slice=vh3tasks.slice','--working-directory='+str(job)]
    for prop in (*properties(spec,job), 'RuntimeMaxSec='+str(spec['timeoutSeconds']+8)+'s',
                 'ReadWritePaths='+' '.join(str(job/x) for x in ('home','tmp','env','out'))):
        args.extend(['--property',prop])
    args.extend(['/usr/bin/python3','-I','-B',str(APP/'d_gate.py')])
    proc = subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                            close_fds=True,bufsize=0)
    seen = [0,0]
    streams = [bytearray(),bytearray()]
    phases = 'language' in spec
    channel = bytearray()
    stages = {k:dict(state='NOT_RUN',exitCode=None,elapsedMs=0) for k in ('compile','run')}
    active = 'compile' if spec.get('resourceProfile')=='build' else 'run'
    phase_at = time.monotonic()
    reason, started = None, False
    end = time.monotonic()+7
    peak = 0
    try:
        with selectors.DefaultSelector() as sel:
            for i,s in enumerate((proc.stdout,proc.stderr)):
                sel.register(s,selectors.EVENT_READ,i)
            gate = bytearray()
            while sel.get_map() or proc.poll() is None:
                for key,_ in sel.select(0.04):
                    part = os.read(key.fd,16384)
                    if not part:
                        sel.unregister(key.fd)
                        continue
                    i = key.data
                    if not started and i == 0:
                        gate.extend(part)
                        need(len(gate) <= 512, 'GATE')
                        if gate.endswith(b'\n'):
                            proof = observe(json.loads(gate),group,spec.get('resourceProfile','project'))
                            need(proof['boot'] == b['bootId'],'BOOT')
                            launch_record(a,proof,create=True)
                            log('start',proof)
                            started = True
                            end = time.monotonic()+spec['timeoutSeconds']
                            need(proc.stdin.write(b'G') == 1,'GATE_WRITE')
                            proc.stdin.close()
                        continue
                    if phases and i==0:
                        channel.extend(part)
                        need(len(channel)<=8192,'PHASE_SIZE')
                        while b'\n' in channel:
                            line,_,channel = channel.partition(b'\n')
                            row = json.loads(line)
                            if 'begin' in row:
                                need(row['begin']==active,'PHASE_ORDER')
                                phase_at=time.monotonic()
                                continue
                            need(row['end']==active and active in stages,'PHASE_ORDER')
                            rc=row['exitCode']
                            stages[active]=dict(state='FAILED' if rc else 'SUCCEEDED',
                                                exitCode=rc,elapsedMs=row['elapsedMs'])
                            for idx in (0,1):
                                data=base64.b64decode(row['data'][idx],validate=True)
                                seen[idx]+=row['sizes'][idx]
                                streams[idx].extend(data[:1024-len(streams[idx])])
                            active='run' if not rc and active=='compile' else None
                        continue
                    seen[i] += len(part)
                    streams[i].extend(part[:1024-len(streams[i])])
                if started:
                    try:
                        peak = max(peak,int((group/'pids.current').read_text()))
                    except FileNotFoundError:
                        pass
                if proc.poll() is not None and not sel.get_map():
                    break
                t = time.monotonic()
                if not started:
                    need(t < end,'NO_GATE')
                elif reason:
                    need(t < end,'STOP_UNKNOWN')
                elif t >= end or cancelled.is_set():
                    if group.exists() and not zero():
                        reason = 'TIMED_OUT' if t >= end else 'CANCELLED'
                        log('stop',dict(reason=reason,at=now()))
                        subprocess.run(['/usr/bin/systemctl','stop','--no-block',unit],check=True,timeout=3)
                        end = time.monotonic()+7
                    else:
                        need(t < end+5,'EXIT_UNKNOWN')
            status = proc.wait(timeout=3)
        need(started,'LAUNCH_FAILED')
        for _ in range(100):
            if zero() and not group.exists():
                break
            time.sleep(.03)
        need(zero() and not group.exists(),'CGROUP_NOT_EMPTY')
    except BaseException:
        print("SUPERVISION_ERROR",a,"started",started,"rc",proc.poll(),"stderr-bytes",seen[1],flush=True)
        proc.stdin.close()
        subprocess.run(['/usr/bin/systemctl','stop','--no-block',unit],timeout=4,check=False)
        raise
    finally:
        proc.stdout.close()
        proc.stderr.close()
    execution = reason or ('SUCCEEDED' if status == 0 else 'FAILED')
    files,manifest = collect(job,spec['artifacts'],ident,spec['version']==2)
    result = dict(targetBinding=b,execution=execution,exitCode=None if reason else status,
                  reason=reason or 'EXIT',stdout=output(streams[0],seen[0]),
                  stderr=output(streams[1],seen[1]),files=files)
    if phases:
        if active:
            # A killed gate cannot assert success or advance to the next stage.
            need(reason or status!=0,'INCOMPLETE_PHASE')
            stages[active]=dict(state=execution,exitCode=result['exitCode'],
                                elapsedMs=int((time.monotonic()-phase_at)*1000))
        else:
            last=stages['run'] if stages['run']['state']!='NOT_RUN' else stages['compile']
            need(last['exitCode']==status and not reason,'PHASE_EXIT')
        result['stages']=stages
    log('result',dict(body=result,resultDigest=digest(result),manifestDigest=digest(manifest),
                      zero=True,peak=peak,endedAt=now(),unit=unit,transportStatus=status))
