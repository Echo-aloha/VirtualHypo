"""Targeted dr-02-r1 tests. Synthetic projects and a temporary SQLite database only."""
import json
import os
import sys
from pathlib import Path
import sqlite3
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import bootstrap_guest as fixture
from d_model import Store, Refusal, encode
import project_store as spool


class Residue(unittest.TestCase):
    def setUp(self):
        f = self.f = fixture.Copies()
        self.addCleanup(f.doCleanups)
        f.setUp()
        self.db = f.db
        self.a = f.b['attemptId']
        self.s = Store.__new__(Store)
        self.s._replay = {}
        self.s._remember(f.row['intent'])
        self.s._current = None
        self.s.record = lambda a: f.row if a == self.a else {}
        with f.db:
            f.db.execute('UPDATE uploads SET writer=?',(spool.temporary_writer(f.b),))

    def release(self):
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            return spool.reclaim_attempt(self.db,self.s,self.a)

    def test_freelist_and_disk_floor(self):
        def space(mib):
            return patch.object(spool.shutil,'disk_usage',return_value=SimpleNamespace(free=mib*1024**2))
        full, idle = spool.allocation(self.db)
        self.assertEqual(idle,0)
        with patch.object(spool,'SPOOL_LIMIT',full), space(512):
            with self.assertRaises(Refusal):
                spool.capacity(self.db)
            self.assertTrue(self.release())
            live, reusable = spool.allocation(self.db)
            self.assertGreater(reusable,0)
            self.assertEqual(live+reusable,full)
            spool.capacity(self.db)
            with space(160), self.assertRaises(Refusal):
                spool.capacity(self.db)

    def test_receipt_retry_after_rollback(self):
        before = encode(self.f.row)
        self.db.execute("""CREATE TEMP TRIGGER busy BEFORE DELETE ON uploads
            BEGIN SELECT RAISE(ABORT,'busy'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.release()
        self.assertEqual(self.db.execute('SELECT count(*) FROM artifacts').fetchone(),(2,))
        self.assertEqual(self.db.execute('SELECT count(*) FROM chunks').fetchone(),(1,))
        self.db.execute('DROP TRIGGER busy')
        self.assertEqual(spool.next_residue(self.db,self.s,''),(self.f.key,self.a))
        self.assertTrue(self.release())
        self.assertFalse(self.release())
        self.assertEqual(spool.next_residue(self.db,self.s,''),('',None))
        self.assertEqual(self.db.execute('SELECT attempt FROM artifacts').fetchall(),[(self.f.other,)])
        self.assertEqual(encode(self.f.row),before)

    def test_idle_binding_and_legacy_guards(self):
        self.assertTrue(self.s.seen(self.f.b['jobId']))
        self.s._current = fixture.uid()
        self.assertFalse(self.release())
        self.s._current = None
        ack = self.f.row.pop('ack')
        self.assertFalse(self.release())
        self.f.row['ack'] = dict(ack,cleanupOpId=fixture.uid())
        with self.assertRaises(Refusal):
            self.release()
        self.f.row['ack'] = ack
        with self.db:
            self.db.execute('UPDATE uploads SET writer=?',(encode(self.f.b),))
        self.assertEqual(spool.next_residue(self.db,self.s,''),('',None))
        self.assertFalse(self.release())
        self.assertEqual(self.db.execute('SELECT count(*) FROM chunks').fetchone(),(1,))


if __name__ == '__main__':
    uid = getattr(os,'getuid',lambda:None)()
    if not ((os.name=='nt' and os.environ.get('VH_ISOLATED')=='temporary-sqlite') or uid==38102):
        raise SystemExit('isolated fixture required')
    result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Residue))
    report = dict(success=result.wasSuccessful(),tests=result.testsRun,uid=uid)
    (Path(os.environ['VH_OUT'])/'summary.json').write_text(json.dumps(report))
    sys.exit(0 if report['success'] and report['tests']==3 else 1)
