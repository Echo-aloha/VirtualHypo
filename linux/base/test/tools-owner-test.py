"""Temporary, synthetic metadata only. No Linux filesystem operations."""
import ast
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock


class Owner(unittest.TestCase):
    def setUp(self):
        root=Path(__file__).resolve().parents[1]
        tree=ast.parse((root/'guest/tools_update.py').read_text('utf8'))
        self.assertNotIn('install',{n.name for n in tree.body if isinstance(n,ast.FunctionDef)})
        tree.body=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in {'protect_node','need'}]
        self.pair=[[3,65],[3,96]]
        self.fd=Mock(O_RDONLY=1,O_NOFOLLOW=2,O_DIRECTORY=4,O_NONBLOCK=8)
        self.fd.open.side_effect=[15,16]
        self.entries=[SimpleNamespace(st_dev=d,st_ino=i,st_uid=1001,st_gid=1001) for d,i in self.pair]
        self.fd.fstat.side_effect=self.entries
        self.ns=dict(NODE_HASH='a'*64,os=self.fd,put=Mock(),BACK=Path('mock'),json=json,
                     node_state=Mock(side_effect=[self.pair,self.pair]))
        exec(compile(tree,'guest/tools_update.py','exec'),self.ns)

    def test_pair(self):
        self.ns['protect_node'](self.pair)
        self.assertEqual([c.args for c in self.fd.fchown.call_args_list],[(15,0,0),(16,0,0)])
        self.assertEqual([c.args for c in self.ns['node_state'].call_args_list],[(1001,),(0,)])
        self.assertEqual(self.ns['put'].call_count,2)

    def test_changed_entry_stops_before_both(self):
        self.entries[1].st_ino+=1
        with self.assertRaisesRegex(SystemExit,'NODE_INODE'):
            self.ns['protect_node'](self.pair)
        self.fd.fchown.assert_not_called()
        self.assertEqual(self.fd.close.call_count,2)

    def test_digest_failure_stops_before_open(self):
        self.ns['node_state'].side_effect=SystemExit('NODE_DIGEST')
        with self.assertRaisesRegex(SystemExit,'NODE_DIGEST'):
            self.ns['protect_node'](self.pair)
        self.fd.open.assert_not_called()

    def test_drift_stops_before_confirmation(self):
        self.ns['node_state'].side_effect=[self.pair,[]]
        with self.assertRaisesRegex(SystemExit,'NODE_VERIFY'):
            self.ns['protect_node'](self.pair)
        self.assertEqual(self.ns['put'].call_count,1)


if __name__=='__main__':
    unittest.main()
