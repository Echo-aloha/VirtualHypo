"""Temporary SQLite and synthetic boot identities only. No service or Linux mounts."""
import json
import os
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'guest'))
import d_model as m
import project_store as spool
with patch.dict(sys.modules,fcntl=types.SimpleNamespace(),c1_probe=types.SimpleNamespace()):
    import task_authorization as auth


class Boot(unittest.TestCase):
    def setUp(self):
        root=Path(os.environ['VH_BUILD'])/m.uid()
        root.mkdir()
        self.root=root
        self.sid,self.boot,self.pin=m.uid(),m.uid(),{'deploymentId':m.uid()}
        (root/'session.head').write_bytes(m.encode([self.sid,175,'a'*64,None]))
        for obj,key,value in [(m,'ROOT',root),(m,'check_session_mount',lambda:None),
                              (m,'protected',lambda p:p.lstat()),
                              (m,'durable',lambda p,b:p.write_bytes(b)),(auth,'ROOT',root),(auth,'CONF',root)]:
            ctx=patch.object(obj,key,value)
            ctx.start()
            self.addCleanup(ctx.stop)
        self.empty_volume()

    def empty_volume(self):
        volume=self.root/m.uid()
        volume.mkdir()
        for obj,key,value in [(m,'SESSION',volume),(spool,'DB',volume/'projects-v2.sqlite')]:
            ctx=patch.object(obj,key,value)
            ctx.start()
            self.addCleanup(ctx.stop)

    def connect(self,boot):
        s=m.open_session(self.pin,self.sid,boot)
        self.addCleanup(s.db.close)
        return s

    def test_same_boot_and_new_boot(self):
        s=self.connect(self.boot)
        a=m.uid()
        s.add(a,'intent',dict(binding={'jobId':m.uid(),'attemptId':a,'leaseId':m.uid()}))
        s.add(a,'receipt',dict(success=True))
        head=s.seq,s.chain
        s.db.close()
        s=self.connect(self.boot)
        self.assertIn('receipt',s.record(a))
        s.db.close()
        with self.assertRaisesRegex(m.Refusal,'STALE_SESSION'):
            self.connect(m.uid())
        self.empty_volume()
        with self.assertRaises(FileNotFoundError):
            self.connect(self.boot)
        new=self.connect(m.uid())
        self.assertEqual((new.seq,new.chain),head)
        self.assertEqual(new.record(a),{})
        self.assertIsNone(new.unresolved())
        self.assertEqual(new.db.execute('select count(*) from audit').fetchone(),(0,))

    def test_spent_and_revoked_survive_new_boot(self):
        s=self.connect(self.boot)
        key,d=m.uid(),m.sha(b'request')
        common=dict(policyId=m.uid(),deploymentId=self.pin['deploymentId'],storeId=self.sid)
        target=dict(vmId=m.uid(),nodeId=m.uid(),configGeneration=2)
        ceiling=dict(id=m.uid())
        grant=dict(**target,**common,id=key,type='ONE_SHOT',subject=ceiling['id'],operation='run',
                   profile='linux-python-offline',ceilingDigest=m.digest(ceiling),requestDigest=d,
                   epoch=7,issued=1,expires=100,production=False)
        binding=dict(**target,controllerEpoch=7,requestDigest=d)
        policy=dict(**common,scopes={d:dict(id=key,sha256=m.digest(grant))})
        with patch.object(auth,'_read',return_value=grant):
            token,_=auth._one_shot(policy,binding,ceiling,s.db,2)
            (self.root/('spent-'+key)).write_bytes(m.encode(token))
            s.db.close()
            self.empty_volume()
            new=self.connect(m.uid())
            with self.assertRaisesRegex(m.Refusal,'GRANT_CONSUMED'):
                auth._one_shot(policy,binding,ceiling,new.db,3)
            (self.root/('task-revoked-'+key)).touch()
            with self.assertRaisesRegex(m.Refusal,'GRANT_REVOKED'):
                auth._one_shot(policy,binding,ceiling,new.db,3)


if __name__=='__main__':
    uid=getattr(os,'getuid',lambda:None)()
    if not ((os.name=='nt' and os.environ.get('VH_ISOLATED')=='temporary-sqlite') or uid==38102):
        raise SystemExit('fixture only')
    result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Boot))
    report=dict(success=result.wasSuccessful(),tests=result.testsRun,uid=uid)
    (Path(os.environ['VH_OUT'])/'summary.json').write_text(json.dumps(report))
    sys.exit(0 if report['success'] and report['tests']==2 else 1)
