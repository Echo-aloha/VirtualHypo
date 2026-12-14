"""Only ephemeral SQLite and the focused 02-D copies tests, under the task UID."""
import json
import os
from pathlib import Path
import sqlite3
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'guest'))
from d_model import Store, encode
from bootstrap_guest import Copies, spool, digest, uid
from unittest.mock import patch
import d_model

class Release(Copies):
    def test_failed_and_missing(self):
        a=self.b['attemptId']
        body=self.row['result']['body']
        body.update(execution='FAILED',exitCode=1,files=[dict(path='proof.txt',missing=True)])
        self.db.execute('DELETE FROM artifacts WHERE attempt=?',(a,))
        self.db.commit()
        for k in ('ack','cleanup','receipt','result'):
            self.row[k].update(resultDigest=digest(body),manifestDigest=digest([dict(path='proof.txt',status='MISSING')]))
        self.assertTrue(self.release())

    def test_orphan(self):
        self.db.execute('UPDATE uploads SET writer=?',(spool.temporary_writer(self.b),))
        for seen,count in [(True,1),(False,0)]:
            spool.reap_inputs(self.db,type('Ledger',(),{'seen':lambda _,j:seen})(),2000)
            self.assertEqual(self.db.execute('SELECT count(*) FROM chunks').fetchone()[0],count)

    def test_chain(self):
        root=Path(os.environ['VH_BUILD'])
        with patch.object(d_model,'protected',lambda p:None), patch.object(d_model,'durable',lambda p,b:p.write_bytes(b)):
            pin,instance={},uid()
            d_model.initialize(root,pin,instance)
            for name in ('cycle.head','head'):
                (root/name).write_bytes(encode([instance,450,'a'*64]))
            s=Store(root,pin,instance)
            self.assertEqual(s.seq,450)
            s.verify()
            queries=[]  # The committed tail, not the entire ledger, is checked per append.
            s.db.set_trace_callback(queries.append)
            a=uid()
            s.add(a,'intent',dict(binding=dict(jobId=uid(),leaseId=uid())))
            self.assertEqual(s.unresolved(),a)
            self.assertTrue(s.seen(s.record(a)['intent']['binding']['jobId']))
            s.add(a,'receipt',dict(success=True))
            self.assertIsNone(s.unresolved())
            self.assertEqual(s.seq,452)
            s.verify()
            self.assertFalse(any('FROM audit ORDER BY seq' in q and 'LIMIT' not in q for q in queries))
            s.db.close()
            s=Store(root,pin,instance)
            with sqlite3.connect(s.path) as rogue:
                rogue.execute("UPDATE identity SET binding='bad'")
            rogue.close()
            with self.assertRaises(d_model.Refusal):
                s.verify()
            s.db.close()

del Copies

class Current(unittest.TestCase):
    def test_active_only(self):
        s = object.__new__(Store)
        db = s.db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.executescript("""PRAGMA trusted_schema=OFF;
            CREATE TABLE audit(seq INTEGER PRIMARY KEY,attempt TEXT,kind TEXT,body BLOB,UNIQUE(attempt,kind));""")
        def put(a,k,b):
            db.execute('INSERT INTO audit(attempt,kind,body) VALUES(?,?,?)',(a,k,encode(b)))
        def start(a):
            put(a,'intent',dict(binding=dict(jobId='j'+a,leaseId='l'+a)))
        for i in range(150):
            start(str(i))
            put(str(i),'receipt',dict(success=True))
        seen = []
        s.record = lambda a: (seen.append(a),Store.record(s,a))[1]
        self.assertIsNone(s.unresolved())
        self.assertEqual(seen,[])
        self.assertTrue(s.seen('j0'))
        self.assertTrue(s.seen('new','l149'))
        self.assertFalse(s.seen('new','fresh'))
        start('active')
        self.assertEqual(s.unresolved(),'active')
        put('active','receipt',dict(success=True))
        self.assertIsNone(s.unresolved())
        put('active','fault',{})
        self.assertEqual(s.unresolved(),'active')
        self.assertEqual(seen,['active','active'])

if __name__ == '__main__':
    assert (os.name=='nt' and os.environ.get('VH_ISOLATED')=='temporary-sqlite') or os.getuid()==38102
    result=unittest.TextTestRunner().run(unittest.defaultTestLoader.loadTestsFromModule(sys.modules[__name__]))
    report=dict(success=result.wasSuccessful(),tests=result.testsRun,uid=getattr(os,'getuid',lambda:None)())
    (Path(os.environ['VH_OUT'])/'summary.json').write_text(json.dumps(report))
    sys.exit(0 if report['success'] and report['tests']==8 else 1)
