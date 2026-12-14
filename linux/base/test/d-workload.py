"""Non-production D1 Guest-only workload. No network connections or secret reads."""
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time

mode, marker = sys.argv[1:]
assert os.getuid() == os.getgid() == 38102 and set(os.getgroups()) <= {38102}
assert set(os.environ) <= {'HOME','TMPDIR','PATH','LANG','VH_OUT','VH_ENV','LC_CTYPE'}
assert not any(Path('/proc/self/fd/'+str(n)).exists() for n in range(3,64))
for path in ('/etc/vh3d/channel.key','/var/lib/vh3receipts','/run/vh3d/supervisor.sock'):
    assert not any(os.access(path,m) for m in (os.R_OK,os.W_OK))
for path in ('/usr/local/lib/vh3d/d_agent.py','/etc/vh3d','/var/lib/vh3work','/sys/fs/cgroup'):
    assert not os.access(path,os.W_OK)
try:
    socket.socket(socket.AF_VSOCK,socket.SOCK_STREAM)
except PermissionError:
    pass
else:
    raise AssertionError('unexpected socket permission')
evidence = dict(uid=os.getuid(),gid=os.getgid(),groups=os.getgroups(),marker=marker,
                executable=sys.executable,version=sys.version.split()[0],pid=os.getpid(),
                cgroup=Path('/proc/self/cgroup').read_text().strip(),
                source=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),isolated=True)
print(json.dumps(evidence,separators=(',',':')),flush=True)
print('stderr-'+marker,file=sys.stderr,flush=True)
if mode == 'artifact':
    (Path(os.environ['VH_OUT'])/'proof.txt').write_bytes(('offline-'+marker).encode())
if mode == 'nonzero':
    sys.exit(7)
if mode in ('cancel','timeout','children'):
    child = subprocess.Popen([sys.executable,'-I','-B','-c','import time; time.sleep(50)'])
    p = Path('/proc')/str(child.pid)
    ids = [s.split()[1:] for s in (p/'status').read_text().splitlines() if s.startswith(('Uid:','Gid:'))]
    cg = (p/'cgroup').read_text().strip()
    assert ids == [['38102']*4]*2 and cg == evidence['cgroup']
    print('child',child.pid,ids[0][0],ids[1][0],cg,flush=True)
    time.sleep(40 if mode != 'children' else 1)
if mode == 'restart':
    time.sleep(12)
