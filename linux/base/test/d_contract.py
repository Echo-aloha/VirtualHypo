"""Run only inside the owner-approved D1 maintenance clone."""
import base64
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'guest'))
from d_model import (snapshot, digest, sha, Refusal, names)

def reject(callback):
    try:
        callback()
    except Refusal:
        return
    raise AssertionError('accepted')

for paths in (['../x'],['/abs'],['a/b','a/b'],['A','a'],['a','a/b'],['z:foo'],['.ssh/a'],['a\\b']):
    reject(lambda: names(paths))
raw = b'print(1)'
item = dict(path='main.py',size=len(raw),sha256=sha(raw))
r = dict(version=1,platform='linux',profile='linux-python-offline',network='offline',
         configGeneration=2,resourcePolicyVersion=1,entrypoint='main.py',arguments=[],
         artifacts=[],timeoutSeconds=5,files=[item])
b = dict(configGeneration=2,requestDigest=digest(r))
f = dict(**item,content=base64.b64encode(raw).decode())
assert snapshot(dict(request=r,snapshot=[f]),b)[1]['main.py']==raw
for bad in (dict(f,symlink='x'),dict(f,hardlink='x'),dict(f,content='AA=='),dict(f,size=9999)):
    reject(lambda: snapshot(dict(request=r,snapshot=[bad]),b))
for bad in (dict(r,env={}),dict(r,timeoutSeconds=True),dict(r,arguments=[1]),dict(r,entrypoint='other.py')):
    reject(lambda: snapshot(dict(request=bad,snapshot=[f]),dict(b,requestDigest=digest(bad))))
