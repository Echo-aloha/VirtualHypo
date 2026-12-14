"""Disk-backed in-process model, no Guest services, no execution."""
import ast, base64, json, os, sys
from pathlib import Path
root = Path.cwd().resolve()
assert root.name=='B1-verify' and root.parent.name=='test-output'
sys.path.insert(0,str(root/'guest'))
import project_store as ps
import c1_probe as wire
import d_model as dm
import d_runner as runner
for profile,expected in [('project',(100,256,24,0)),('dev',(100,512,48,32)),('build',(200,1024,64,96))]:
    props=list(runner.properties({'version':2,'resourceProfile':profile},root))
    cpu,mem,pids,scratch=expected
    assert f'CPUQuota={cpu}%' in props and f'MemoryMax={mem}M' in props and f'TasksMax={pids}' in props
    assert 'NoNewPrivileges=yes' in props and 'CapabilityBoundingSet=' in props and 'PrivateNetwork=yes' in props
    if scratch:
        assert any(f'size={scratch}M,' in v and (':rw,exec,' if profile=='build' else ':rw,noexec,') in v for v in props)
for path in (root/'guest').glob('*.py'):
    ast.parse(path.read_bytes(),filename=str(path))
ps.DB = root/'guest.sqlite'
ps.ROOT = root
if os.name=='nt':
    # This fixture cannot measure Linux ownership or chmod.
    def verify(path):
        assert path==ps.DB and path.is_file() and path.stat().st_nlink==1
    ps.protected = verify
ps.provision()
# Supervisor hello/health depends on a working storage query even on an empty spool.
initial=ps.storage()
assert initial['dbBytes']==ps.DB.stat().st_size and initial['sidecars']==[0,0,0]
assert initial['available']>0 and initial['sealed']==initial['incomplete']==initial['artifactBytes']==0
assert initial['receiptReferences']==initial['previewBytes']==0
key = os.urandom(32)
class Evidence:
    def unresolved(self):
        return self.attempt
    def record(self,attempt):
        assert attempt==self.attempt
        return self.row
s = Evidence()
def handle(m):
    q=m['q']
    current=m['writer']
    if q['action']=='policy':
        return {'limit':ps.tool_profile(q['spec'])}
    if q['action']=='stage':
        b=q['binding']
        snap=ps.Sealed(q['input'],b,current,q['development'])
        src=root/'sealed'
        src.mkdir()
        if os.name=='nt':
            # Synthetic archive, never execute the fixture file.
            ps.os.fchmod=lambda fd,mode:None
        paths=snap.materialize(src)
        assert len(paths)==512 and (src/'app/main.py').read_bytes()==b'# data only\n'
        s.attempt=b['attemptId']
        job=root/s.attempt
        out=job/'out'
        out.mkdir(parents=True)
        (out/'empty.bin').touch()
        with (out/'large.bin').open('xb') as stream:
            for _ in range(64):
                stream.write(bytes(range(256))*256)
        files,manifest=ps.archive(job,['empty.bin','large.bin'],(out/'empty.bin').stat().st_uid)
        capacity=ps.storage()
        assert capacity['sealed']>=1 and capacity['artifactBytes']==4194304 and capacity['receiptReferences']==1
        s.row=dict(intent=dict(binding=b,leaseUntil=dm.now()+600000),
                   result=dict(zero=True,body=dict(files=files)))
        return dict(files=files,manifest=manifest)
    payload=base64.b64encode(dm.encode(q)).decode()
    req=dict(op='projectV2',payload=dict(data=payload),binding=current)
    wiredata=wire.pack(key,req,'host',524288)
    assert wire.unpack(key,wiredata[4:],524288)==req
    if len(wiredata)>16388:
        try:
            wire.unpack(key,wiredata[4:])
            raise AssertionError('control frame accepted')
        except ValueError:
            pass
    meta=ps.download(q,s,current) if q['action']=='get' else ps.receive(q,current)
    reply=dict(status='TRANSFER',targetBinding=q['binding'],meta=meta)
    assert len(dm.encode(reply))<270336
    return reply
for line in sys.stdin.buffer:
    try:
        result=handle(json.loads(line))
    except dm.Refusal as e:
        result=dict(error=str(e))
    print(json.dumps(result,separators=(',',':')), flush=True)
