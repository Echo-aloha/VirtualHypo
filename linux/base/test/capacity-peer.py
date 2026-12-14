"""One local request inside a Linux dev job. No supervisor, live paths or ledger."""
import json, os, stat, sys
from pathlib import Path
lab = Path.cwd().resolve()
assert os.getuid() == 38102 and lab.parent.name == 'B1-verify'
assert Path(os.environ['VH_BUILD']).resolve() in lab.parents
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'guest'))
import project_store as ps
import d_model as dm

ps.DB = lab/'input.sqlite'
ps.ROOT = Path('/')  # the free-space observation, never a write target
def protected(p):
    s = p.lstat()
    assert p == ps.DB and stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid()
    assert s.st_nlink == 1 and not s.st_mode & 0o077
ps.protected = protected
if not ps.DB.exists():
    ps.provision()
m = json.loads((lab/'call.json').read_bytes())
class Ledger:
    def seen(self, job):
        return job in m['seen']
    def unresolved(self):
        return m.get('unresolved')
def counts():
    with ps.opened() as db:
        return dict(uploads=db.execute('SELECT count(*) FROM uploads').fetchone()[0],
                    sealed=db.execute('SELECT count(*) FROM uploads WHERE sealed=1').fetchone()[0],
                    chunks=db.execute('SELECT count(*) FROM chunks').fetchone()[0],
                    size=db.execute('SELECT coalesce(sum(length(data)),0) FROM chunks').fetchone()[0])
q = m['q']
before = counts()
out = {}
try:
    if m['op']=='projectV2':
        out = ps.receive(q,m['writer'],Ledger())
    if m['op']=='run':
        sealed = ps.Sealed(q['input'],q['binding'],m['writer'],q['development'])
        dest = lab/q['binding']['attemptId']
        dest.mkdir()
        sealed.materialize(dest)
        script = (dest/'task.py').read_bytes()
        assert script == b"record_start()\n"
        def record_start():
            with (lab/'starts').open('a') as f:
                print(q['binding']['jobId'],file=f)
        exec(compile(script,'task.py','exec'),{'__builtins__':{},'record_start':record_start})
    if m['op']=='finalize':
        with ps.opened() as db:
            assert ps.reclaim_copies(db,q['binding'],m['record'],temporary_only=True)
except dm.Refusal as exc:
    out = dict(refused=str(exc))
print(json.dumps(dict(before=before,after=counts(),out=out)))
