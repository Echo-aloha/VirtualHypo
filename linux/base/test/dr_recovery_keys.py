"""WSL_TEST for the offline key input. Only new temporary files are used."""
import tempfile
import unittest
from pathlib import Path
import sys
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'guest'))
import dr_offline as dr


class RecoveryKeys(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='vh-p0e-key-test-')
        self.addCleanup(self.tmp.cleanup)
        self.kit = Path(self.tmp.name)
        self.new = self.kit / 'new-keys'
        self.new.mkdir(mode=0o700)
        self.task, self.maint = bytes(range(1, 33)), bytes(range(33, 65))
        self.slot('task', self.task)
        self.slot('maintenance', self.maint)
        self.ticket = dict(vmId=dr.VM, dbId=dr.DB, storeId=dr.SID, high=377, chain='a'*64, policy='b'*64, floorEpoch=49)
        anchor = dict(vmId=dr.VM, dbId=dr.DB, storeId=dr.SID, high=377, chain='a'*64, policy='b'*64,
                      writer={'controllerEpoch':48}, boot=str(uuid.uuid4()))
        self.ticket['recovery'] = dict(anchor=anchor, anchorDigest=dr.sha(dr.raw(anchor)),
                                      previousKeyHashes=['c'*64,'d'*64],
                                      newKeyHashes=dict(task=dr.sha(self.task),maintenance=dr.sha(self.maint)))

    def slot(self, name, material):
        p=self.new/name
        p.write_bytes(material)
        p.chmod(0o600)

    def test_new_key_files_are_separate_and_pin_matches(self):
        anchor,keys=dr.recovery_keys(self.kit,self.ticket)
        self.assertEqual(anchor['high'],377)
        self.assertEqual(keys[dr.CONF+'/channel.key'],self.task)
        self.assertEqual(keys['etc/vh3-maint/channel.key'],self.maint)

    def test_pinned_old_key_is_rejected_on_either_role(self):
        self.ticket['recovery']['previousKeyHashes'][1]=dr.sha(self.maint)
        with self.assertRaisesRegex(RuntimeError,'RECOVERY_KEYS'):
            dr.recovery_keys(self.kit,self.ticket)

    def test_copy_of_new_task_key_cannot_be_used_for_maintenance(self):
        self.slot('maintenance',self.task)
        self.ticket['recovery']['newKeyHashes']['maintenance']=dr.sha(self.task)
        with self.assertRaisesRegex(RuntimeError,'RECOVERY_KEYS'):
            dr.recovery_keys(self.kit,self.ticket)

    def test_wrong_floor_or_hash_rejected(self):
        self.ticket['floorEpoch']=48
        with self.assertRaisesRegex(RuntimeError,'RECOVERY_WRITER'):
            dr.recovery_keys(self.kit,self.ticket)
        self.ticket['floorEpoch']=49
        self.slot('task',b'x'*32)
        with self.assertRaisesRegex(RuntimeError,'RECOVERY_KEYS'):
            dr.recovery_keys(self.kit,self.ticket)

    def test_incomplete_anchor_and_symlink_rejected(self):
        self.ticket['recovery']['anchor']['high']=376
        with self.assertRaisesRegex(RuntimeError,'RECOVERY_ANCHOR'):
            dr.recovery_keys(self.kit,self.ticket)
        self.ticket['recovery']['anchor']['high']=377
        (self.new/'task').unlink()
        (self.new/'task').symlink_to(self.new/'maintenance')
        with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_FILE'):
            dr.recovery_keys(self.kit,self.ticket)


if __name__=='__main__':
    unittest.main(verbosity=2)
