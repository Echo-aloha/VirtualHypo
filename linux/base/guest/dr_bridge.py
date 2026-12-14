"""Fixed CIDATA runcmd, only inside the independent helper boot."""
import stat
import json, os, shutil, socket, struct, subprocess, sys, time
from pathlib import Path

SEED = Path('/mnt/seed')
KIT = Path('/mnt/dr-kit')
sys.path.insert(0, str(SEED/'guest'))
import c1_probe as wire
import dr_offline as dr
from dr_offline import need, raw, sha, read, run, SRC, DST, STATE, CONF, APP
from dr_media import checksum


def gate(phase, fact='OK', confirm='-'):
    with socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM) as listener:
        listener.bind((socket.VMADDR_CID_ANY, 49923))
        listener.listen(1)
        listener.settimeout(120)
        conn, peer = listener.accept()
        with conn:
            need(peer[0] == socket.VMADDR_CID_HOST, 'PEER')
            end = time.monotonic()+4
            size, = struct.unpack('>I', wire.read_exact(conn,4,end))
            need(0 < size <= 2048, 'SIZE')
            q = wire.unpack(key, wire.read_exact(conn,size,end))
            now = time.time_ns()//1000000
            need(set(q)=={'phase','run','requestId','deadlineUtc','vm','confirm'} and
                 q['phase']==phase and q['run']==t['operationId'] and wire.valid_uuid(q['requestId'])
                 and q['vm']==dr.VM and q['confirm']==confirm and type(q['deadlineUtc']) is int
                 and now < q['deadlineUtc'] <= min(now+10000,t['expires']) and wire.network()['offline'], 'STEP')
            conn.settimeout(2)
            conn.sendall(wire.pack(key,dict(q,boot=boot,fact=fact),'guest'))


def invoke(action, **extra):
    check_kit()
    media = action=='layout'
    name = 'dr_media.py' if media else 'dr_offline.py'
    run('mount','-t','tmpfs','-o','size=4M,nodev,nosuid,noexec,mode=0700','tmpfs',KIT)
    shutil.copytree(SEED/'guest', KIT/'guest')
    program = KIT/'guest'/name
    data = raw(dict(t, action=action, program=checksum(program), **extra))
    digest = sha(data)
    (KIT/('media.json' if media else 'ticket.json')).write_bytes(data)
    run('mount','-o','remount,ro,nodev,nosuid,noexec',KIT)
    gate(action, digest)
    gate(action+'_go', confirm=digest)
    result = subprocess.check_output(['/usr/bin/python3','-IB',program,action,digest],
                                     text=True, timeout=1800).strip()
    expected = 'DR_MEDIA_OK layout' if media else 'DR_OK '+action
    need(result.splitlines()[-1]==expected,'EXIT')
    run('umount',KIT)
    gate(action+'_ok', result.replace('\n','|'))


def device(letter, lun):
    path='/dev/sd'+letter
    for _ in range(90):
        if Path(path).is_block_device():
            break
        time.sleep(1)
    run('udevadm','settle','--timeout=20')
    ident=Path('/sys/class/block/sd'+letter+'/device').resolve().name
    need(ident.split(':')[-1]==str(lun) and int(run('blockdev','--getsize64',path))==32*1024**3
         and not run('lsblk','-nro','MOUNTPOINTS',path),'DRIVE')
    serial=run('lsblk','-ndo','SERIAL',path)
    need(serial and len(serial)<=128 and all(c.isalnum() or c in '._-' for c in serial),'SERIAL')
    return serial


def mount(letter, root, write=False, part='1'):
    root.mkdir(exist_ok=True)
    need(root.resolve()==root and not root.is_mount(),'PATH')
    opts='rw' if write else ('ro,noload' if part!='15' else 'ro')
    run('mount','-o',opts+',nosuid,nodev,noexec','/dev/sd'+letter+part,root)


def security():
    paths=['etc/shadow','etc/gshadow','etc/vh3-maint/channel.key']
    paths.extend(CONF+'/'+n for n in ('binding.json','channel.key','dev-permit.json','store.id',
                                      'tools.json','task-admission.json'))
    for sub,pat in ((CONF,'task-revoked-*'),(STATE,'spent-*')):
        paths.extend(str(p.relative_to(SRC)) for p in (SRC/sub).glob(pat))
    audit='var/lib/private/vh3-maint-audit/decisions.sqlite'
    if not (SRC/audit).exists():
        audit='var/lib/vh3-maint-audit/decisions.sqlite'
    paths.append(audit)
    need(all((SRC/n).resolve()==SRC/n and (SRC/n).is_file() for n in paths),'SECURITY')
    return {n:checksum(SRC/n) for n in paths}


def anchor():
    pin=json.loads(read(SRC/CONF/'binding.json'))
    writer=json.loads(read(SRC/STATE/'writer.json'))
    grant=json.loads(read(SRC/CONF/'dev-permit.json'))
    sid,high,chain=json.loads(read(SRC/STATE/'head'))
    need(sid==dr.SID and high==t['high'] and len(chain)==64 and
         all(pin[k]==writer[k]==v for k,v in t['identity'].items()) and
         writer['controllerEpoch']<t['floorEpoch'] and grant['sha256']==t['policy'] and
         grant['type']=='PERMANENT' and grant['revision']==2 and
         not any(os.path.lexists(SRC/CONF/k) for k in ('dev.pause','dev.revoked','er2.json','er-maintenance.json')),
         'CURRENT')
    return chain


def mounted():
    # is_mount alone misses same-filesystem bind mounts. KIT is a fixed ASCII path.
    return KIT.is_mount() or any(row.split()[4] == str(KIT)
                                 for row in Path('/proc/self/mountinfo').read_text().splitlines())


def check_kit():
    info = KIT.lstat()
    need(stat.S_ISDIR(info.st_mode) and KIT.resolve(strict=True) == KIT, 'KIT_PATH')
    need(info.st_uid == info.st_gid == 0 and stat.S_IMODE(info.st_mode) == 0o700, 'KIT_ACCESS')
    need(not mounted(), 'KIT_MOUNT')
    need(not any(KIT.iterdir()), 'KIT_CONTENT')


def prepare_kit():
    try:
        KIT.mkdir(mode=0o700)
    except FileExistsError:
        pass  # capture unmounts tmpfs but intentionally leaves its empty mount point
    check_kit()


def diagnose(step, exc):
    reason = str(exc) if type(exc) is RuntimeError and str(exc) in (
        'KIT_PATH', 'KIT_ACCESS', 'KIT_MOUNT', 'KIT_CONTENT', 'HELPER', 'MEDIA_PIN') else 'OTHER'
    label = {'KIT':'/mnt/dr-kit', 'MEDIA':'/mnt/seed/guest', 'SCOPE':'/mnt/seed',
             'READY':'vsock:49923', 'BOOT':'/proc/sys/kernel/random/boot_id'}.get(step, '-')
    msg = f'DR_ERROR step:{step} type:{type(exc).__name__} errno:{getattr(exc,"errno",None)} reason:{reason} path:{label}'
    print(msg, file=sys.stderr, flush=True)
    if __name__ == '__main__':
        try:
            with open('/dev/tty1', 'w') as tty:
                print(msg, file=tty)
        except OSError:
            pass


def cloud_evidence():
    # Never transmit raw cloud-init data or command lines. Match only a known signature.
    for name in ('cloud-init-output.log', 'cloud-init.log'):
        path = Path('/var/log') / name
        try:
            st = path.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_uid != 0:
                continue
            with path.open('rb') as f:
                f.seek(max(0, st.st_size-262144))
                tail = f.read(262144)
            if b'dr_bridge.py' in tail and b"FileExistsError: [Errno 17] File exists: '/mnt/dr-kit'" in tail:
                return 'KIT_EEXIST ' + name
        except OSError:
            continue
    return 'UNAVAILABLE'


def prepare():
    os.umask(0o077)
    global step
    step = 'HELPER'
    need(t['role'] in ('capture','bind') and t['vmId']==dr.VM and t['storeId']==dr.SID and t['dbId']==dr.DB
         and len(key)==32 and wire.network()['offline'] and run('systemd-detect-virt')=='microsoft'
         and run('findmnt','-no','SOURCE','/').startswith('/dev/sda')
         and not any(Path('/dev/sd'+i).exists() for i in 'bc'),'HELPER')
    for tool in ('sfdisk','mkfs.ext4','mkfs.fat','tar','wipefs','blkid','lsblk','blockdev'):
        step = 'TOOL_' + tool
        need(shutil.which(tool),'DEPENDENCY_'+tool)
    step = 'MEDIA'
    for name,pin in t['pins'].items():
        need(checksum(SEED/'guest'/name)==pin,'MEDIA_PIN')
    step = 'KIT'
    prepare_kit()
    step = 'SCOPE'
    return checksum(SEED/'scope.json')


def main():
    global step
    step = 'PREPARE'
    try:
        digest = prepare()
        step = 'READY'
        gate('ready', digest)
    except Exception as exc:
        diagnose(step, exc)
        raise
    if t['role'] == 'bind':
        gate('diagnostics', cloud_evidence())
    a=device('b',1)
    run('blockdev','--setro','/dev/sdb')
    mount('b',SRC)
    chain=anchor()
    gate('source',a+'|'+chain)
    b=device('c',2)
    need(b!=a,'ALIAS')
    gate('target',b)
    if t['role']=='capture':
        dr.image(SRC,dr.OLD)
        need(not run('wipefs','-n','--noheadings','/dev/sdc'),'NOT_BLANK')
        run('umount',SRC)
        run('blockdev','--setrw','/dev/sdb')
        mount('b',DST,True)
        invoke('install',destination='/dev/sdb1')
        run('umount',DST)
        run('blockdev','--setro','/dev/sdb')
        invoke('layout',scratchSerial=b,sourceRaw=checksum('/dev/sdb'),scratchRaw=checksum('/dev/sdc'))
        mount('b',SRC)
    need(anchor()==chain and json.loads(read(SRC/STATE/'session.head'))==[dr.SID,t['high'],chain,None],'HEAD')
    files=security()
    gate('security',sha(raw(files)))
    mount('c',DST,True)
    if t['role']=='capture':
        for root,letter in ((SRC,'b'),(DST,'c')):
            mount(letter,root/'boot',root==DST,'16')
            mount(letter,root/'boot/efi',root==DST,'15')
        invoke('capture',destination='/dev/sdc1')
        for unit in dr.UNITS:
            need(os.readlink(DST/'etc/systemd/system'/(unit+'.service'))=='/dev/null','SERVICE')
        for n in ('usr/bin/python3.12','usr/bin/bash','usr/bin/x86_64-linux-gnu-gcc-13',
                  'usr/bin/x86_64-linux-gnu-g++-13','opt/node/bin/node','opt/vh3-make-4.4.1/bin/make'):
            need(checksum(SRC/n)==checksum(DST/n),'TOOL')
        for root in (DST,SRC):
            run('umount',root/'boot/efi')
            run('umount',root/'boot')
    else:
        need(chain==t['chain'] and sha(raw(files))==t['security'],'DRIFT')
        invoke('bind',destination='/dev/sdc1',files=files)
    run('umount',DST)
    run('umount',SRC)
    os.sync()
    gate('done')


if __name__=='__main__':
    step = 'SCOPE'
    try:
        t=json.loads((SEED/'scope.json').read_bytes())
        key=(SEED/'channel.key').read_bytes()
        step = 'BOOT'
        boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    except Exception as exc:
        diagnose(step, exc)
        raise
    main()
