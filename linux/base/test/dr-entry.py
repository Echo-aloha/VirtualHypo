"""Synthetic in-memory proof exchange. No device, process or socket access."""
import sys, tempfile, json, struct, time, uuid
from pathlib import Path
from unittest.mock import patch, MagicMock

root = Path(__file__).resolve().parents[1]
assert root.is_relative_to(Path(tempfile.gettempdir()).resolve())
sys.path.insert(0, str(root/'guest'))
import dr_bridge as b

b.t = dict(operationId=str(uuid.uuid4()), expires=int(time.time()*1000)+30000)
b.boot = str(uuid.uuid4())
b.key = bytes(range(32))
q = dict(phase='bind_go', run=b.t['operationId'], requestId=str(uuid.uuid4()),
         deadlineUtc=int(time.time()*1000)+8000, vm=b.dr.VM, confirm='d'*64)
for case in ('ok','key','digest','deadline','vm','peer'):
    data = dict(q)
    if case=='deadline': data['deadlineUtc']=1
    if case=='digest': data['confirm']='e'*64
    if case=='vm': data['vm']=str(uuid.uuid4())
    frame=b.wire.pack(bytes(32) if case=='key' else b.key,data,'host')
    conn=MagicMock()
    conn.recv.side_effect=[frame[:4],frame[4:]]
    conn.__enter__.return_value=conn
    with patch.object(b.socket,'AF_VSOCK',40,create=True), patch.object(b.socket,'VMADDR_CID_ANY',-1,create=True), \
         patch.object(b.socket,'VMADDR_CID_HOST',2,create=True), patch.object(b.socket,'socket') as sock, \
         patch.object(b.wire,'network',return_value={'offline':True}):
        sock.return_value.__enter__.return_value.accept.return_value=(conn,(3 if case=='peer' else 2,0))
        try:
            b.gate('bind_go',confirm=q['confirm'])
        except (ValueError,RuntimeError) as e:
            assert case!='ok' and str(e) in ('AUTH','STEP','PEER'), (case,e)
            conn.sendall.assert_not_called()
        else:
            assert case=='ok'
            assert conn.sendall.call_args.args[0]==b.wire.pack(b.key,dict(q,boot=b.boot,fact='OK'),'guest')
print('PASS Guest synthetic wire, wrong key, digest, deadline, VM and peer rejection')
