"""D1 transport. One bounded authenticated exchange, no task credentials or admin opcode."""
import os
import sys
sys.path.insert(0,'/usr/local/lib/vh3d')
import base64
import platform
import socket
import time
from d_model import (CONF,SOCK,AGENT,OPS,Path,valid,uid,need,shape,encode,sha,now,Refusal)
import c1_probe as wire

def serve():
    need(os.getuid() == os.getgid() == AGENT,'AGENT_ID')
    pin = wire.decode((CONF/'binding.json').read_bytes())
    wire.validate_binding(pin)
    key = (Path(os.environ['CREDENTIALS_DIRECTORY'])/'channel').read_bytes()
    need(len(key) == 32, 'KEY')
    session = dict(**pin,agentInstanceId=uid(),bootId=Path('/proc/sys/kernel/random/boot_id').read_text().strip())
    seen = {}
    with socket.socket(socket.AF_VSOCK,socket.SOCK_STREAM) as server:
        server.bind((socket.VMADDR_CID_ANY,wire.PORT))
        server.listen(3)
        while True:
            conn,peer = server.accept()
            with conn:
                try:
                    end = time.monotonic()+9
                    need(peer[0] == socket.VMADDR_CID_HOST and conn.getsockname()[1] == wire.PORT,'CID')
                    size = int.from_bytes(wire.read_exact(conn,4,end-7),'big')
                    q = wire.unpack(key,wire.read_exact(conn,size,end,524288),524288)
                    bulk = q.get('op') == 'projectV2'
                    need(bulk or size <= wire.LIMIT,'LIMIT')
                    limit = 524288 if bulk else wire.LIMIT
                    conn.setblocking(False)
                    try:
                        need(not conn.recv(1),'EXTRA')
                    except BlockingIOError:
                        pass
                    shape(q,wire.FIELDS)
                    op,rid,t = q['op'],q['requestId'],now()
                    need(type(q['major']) is int and q['major'] == 3 and type(q['minor']) is int
                         and q['minor'] == 0 and valid(rid) and type(q['deadlineUtc']) is int
                         and t < q['deadlineUtc'] <= t+10000 and (op in OPS or op in wire.OPS),'PROTOCOL')
                    if op == 'hello':
                        grant = q['binding']
                        wire.validate_binding(grant)
                        need(all(grant[k] == v for k,v in pin.items() if k not in
                                 ('controllerEpoch','controllerInstanceId')) and
                             grant['controllerEpoch'] > pin['controllerEpoch'] and
                             grant['controllerInstanceId'] != pin['controllerInstanceId'],'SESSION')
                        candidate = dict(session,**grant)
                    else:
                        need(encode(q['binding']) == encode(session),'SESSION')
                        candidate = session
                    seen = {k:v for k,v in seen.items() if v > t}
                    need(rid not in seen and len(seen) < 256,'REPLAY')
                    seen[rid] = q['deadlineUtc']
                    network = wire.network()
                    need(network['offline'],'NETWORK')
                    shape(q['payload'],['data'])
                    value = q['payload']['data']
                    raw = base64.b64decode(value,validate=True)
                    need(len(raw) <= (270336 if bulk else 8400) and base64.b64encode(raw).decode() == value,'LIMIT')
                    data = wire.decode(raw,limit)
                    need(encode(data) == raw,'CANONICAL')
                    if op == 'run':
                        shape(data, ['binding','input','development'])
                        ref = data['development']
                        shape(ref, ['id','scope','type','revision','sha256'])
                        need(ref['type'] == 'PERMANENT' and ref['scope'] == 'linux-dev' and valid(ref['id'])
                             and type(ref['revision']) is int and 2 <= ref['revision'] <= 9007199254740991
                             and type(ref['sha256']) is str and len(ref['sha256']) == 64
                             and all(c in '0123456789abcdef' for c in ref['sha256']), 'DEV_SCOPE')
                    message = encode(dict(q,binding=candidate,payload=data))
                    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as local:
                        local.settimeout(4)
                        local.connect(SOCK)
                        local.sendall(len(message).to_bytes(4,'big')+message)
                        n = int.from_bytes(wire.read_exact(local,4,end),'big')
                        r = wire.decode(wire.read_exact(local,n,end,limit),limit)
                    if op == 'hello' and r.get('status') == 'ONLINE' and r.get('writerConfirmed') is True:
                        session = candidate
                    if op in wire.OPS and r.get('status') == 'ONLINE':
                        r.update(uid=os.getuid(),gid=os.getgid(),pid=os.getpid(),network=network,
                                 python=platform.python_version(),machineDigest=sha(Path('/etc/machine-id').read_bytes().strip()),
                                 port=wire.PORT,dispatchable=False,operations=sorted(OPS))
                    encoded = encode(r)
                    need(len(encoded) <= (270336 if bulk else 8200),'LIMIT')
                    # Correlate failed hello with the attempted grant without installing it.
                    reply = dict(q,binding=candidate,payload={'data':base64.b64encode(encoded).decode()})
                    packet = wire.pack(key,reply,'guest',limit)
                    conn.settimeout(wire.remaining(end))
                    conn.sendall(packet)
                except (OSError,KeyError,TypeError,ValueError,RecursionError,Refusal):
                    continue

if __name__ == '__main__':
    serve()
