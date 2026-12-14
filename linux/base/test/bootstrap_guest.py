"""Run offline under the normal VH task UID. All SQLite data is in the task tmpfs."""
from pathlib import Path
import json
import os
import sqlite3
import sys
import time
import unittest
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'guest'))
import project_store as spool
from d_model import Refusal, sha, digest, encode


def uid():
    return str(uuid.uuid4())


class Copies(unittest.TestCase):
    def setUp(self):
        self.db = db = sqlite3.connect(Path(os.environ['VH_BUILD']) / (uid()+'.db'))
        self.addCleanup(db.close)
        for sql in spool.SCHEMA:
            db.execute(sql)
        self.b = b = dict(attemptId=uid(), jobId=uid(), requestDigest=sha(b'request'),
                          bootId=uid(),vmId=uid(),nodeId=uid(),controllerEpoch=3,controllerInstanceId=uid())
        self.key = uid()
        data = b'x'*65536
        head = encode([dict(path='main.py', size=len(data), sha256=sha(data))])
        raw = len(head).to_bytes(4,'big')+head+data
        project = dict(count=1,size=len(raw),sha256=sha(raw))
        link = dict(uploadId=self.key,requestDigest=b['requestDigest'],jobId=b['jobId'],projectDigest=sha(raw))
        anchor = encode(dict(binding=link,project=project))
        db.execute('INSERT INTO uploads VALUES(?,?,?,?,1,?)',(self.key,anchor,encode(b),len(raw),1234))
        db.execute('INSERT INTO chunks VALUES(?,?,?,?)',(self.key,0,raw,sha(raw)))
        self.other = uid()
        for a in (b['attemptId'],self.other):
            db.execute('INSERT INTO artifacts VALUES(?,?,?,?,?)',(a,'proof.txt',0,data,sha(data)))
        files = [dict(path='proof.txt',external=True,size=len(data),sha256=sha(data))]
        body = dict(targetBinding=b,execution='SUCCEEDED',exitCode=0,reason='EXIT',files=files)
        manifest = [dict(path='proof.txt',size=len(data),sha256=sha(data),status='VERIFIED')]
        hashes = dict(resultDigest=digest(body),manifestDigest=digest(manifest))
        op = dict(cleanupOpId=uid(),**hashes)
        self.row = dict(intent=dict(binding=b),result=dict(body=body,zero=True,**hashes),
                        ack=dict(binding=b,**op),cleanup=dict(binding=b,**op),
                        receipt=dict(targetBinding=b,success=True,processesZero=True,workspaceRemoved=True,
                                     protectedRootVerified=True,source='LINUX_CGROUP_V2',**op))
        db.commit()

    def release(self):
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            return spool.reclaim_copies(self.db,self.b,self.row)

    def test_retention(self):
        for key,field,value in [('ack','cleanupOpId',uid()),('receipt','success',False),
                                ('receipt','resultDigest','0'*64),('result','zero',False)]:
            old = self.row[key][field]
            self.row[key][field] = value
            with self.assertRaises(Refusal):
                self.release()
            self.row[key][field] = old
        self.db.execute("UPDATE artifacts SET sum='bad' WHERE attempt=?",(self.b['attemptId'],))
        self.db.commit()
        with self.assertRaises(Refusal):
            self.release()
        self.assertEqual(self.db.execute('SELECT count(*) FROM chunks').fetchone(),(1,))
        self.assertEqual(self.db.execute('SELECT count(*) FROM artifacts').fetchone(),(2,))

    def test_rollback(self):
        db = self.db
        db.execute("""CREATE TEMP TRIGGER interrupt BEFORE DELETE ON uploads
                    BEGIN SELECT RAISE(ABORT,'interrupted'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.release()
        for table, count in [('artifacts',2), ('uploads',1), ('chunks',1)]:
            self.assertEqual(db.execute('SELECT count(*) FROM '+table).fetchone(),(count,))

    def test_unconfirmed_or_wrong_manifest(self):
        ack = self.row.pop('ack')
        with self.assertRaises(KeyError):
            self.release()
        self.row['ack'] = ack
        for k in ('ack','receipt','result','cleanup'):
            self.row[k]['manifestDigest'] = '0'*64
        with self.assertRaises(Refusal):
            self.release()
        self.assertEqual(self.db.execute('SELECT count(*) FROM artifacts').fetchone(),(2,))

    def test_reuse(self):
        db = self.db
        pages = lambda: db.execute('pragma page_count').fetchone()[0]
        before = pages()
        self.assertTrue(self.release())
        self.assertFalse(self.release())
        self.assertEqual(db.execute('SELECT attempt FROM artifacts').fetchall(),[(self.other,)])
        self.assertEqual(db.execute('SELECT count(*) FROM chunks').fetchone(),(0,))
        free = db.execute('pragma freelist_count').fetchone()[0]
        self.assertGreater(free,0)
        db.execute('INSERT INTO chunks VALUES(?,?,?,?)',(uid(),0,b'z'*65536,sha(b'z'*65536)))
        db.commit()
        self.assertEqual(pages(),before)
        self.assertLess(db.execute('pragma freelist_count').fetchone()[0],free)
        self.assertEqual(db.execute('pragma integrity_check').fetchone(),('ok',))
        print('Guest pages',before,'freed',free,'after reuse',pages())


if __name__ == '__main__':
    from maint_policy_test import Policy
    start = time.monotonic_ns()
    suite = unittest.defaultTestLoader.loadTestsFromModule(sys.modules[__name__])
    report = unittest.TextTestRunner(verbosity=2).run(suite)
    summary = dict(tests=report.testsRun,success=report.wasSuccessful(),uid=os.getuid(),
                   elapsedUs=(time.monotonic_ns()-start)//1000)
    (Path(os.environ['VH_OUT'])/'summary.json').write_text(json.dumps(summary))
    sys.exit(0 if report.wasSuccessful() and report.testsRun>=6 else 1)
