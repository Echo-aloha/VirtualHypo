"""Offline policy tests, no network, no accounts, no real identity material."""
from pathlib import Path
import sys
import unittest
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'guest'))
import maint_permit as policy


class Policy(unittest.TestCase):
    def setUp(self):
        self.boot = str(uuid.uuid4())
        self.pin = {k: str(uuid.uuid4()) for k in ('vmId', 'deploymentId', 'nodeId', 'serviceId')}
        fields = dict(protocol=policy.PROTOCOL, principal=policy.PRINCIPAL, target=self.pin,
                      expectedBoot=self.boot, op='maintenanceStatus',
                      permitId=str(uuid.uuid4()), requestId=str(uuid.uuid4()))
        self.grant = dict(fields, issued=100, expires=1000)
        self.query = dict(fields, deadlineUtc=600)

    def test_policy(self):
        for change, revoked, used, expected in [
                ({}, False, False, 'ALLOW'), ({}, True, False, 'REVOKED'),
                ({}, False, True, 'CONSUMED'), (dict(target={}), False, False, 'TARGET'),
                (dict(principal=''), False, False, 'IDENTITY'),
                (dict(op='other'), False, False, 'OPERATION'),
                (dict(op='verifyInstallation'), False, False, 'BINDING'),
                (dict(deadlineUtc=1001), False, False, 'DEADLINE'),
                (dict(extra=1), False, False, 'FORMAT')]:
            with self.subTest(expected=expected):
                self.assertEqual(policy.decision(dict(self.query, **change), self.grant, self.pin,
                                                 self.boot, 500, revoked, used), expected)

    def test_missing_invalid_and_expired(self):
        for p in (None, {}, dict(self.grant, expires=True), dict(self.grant, expires=1000001),
                  dict(self.grant, expires=500), dict(self.grant, issued=501)):
            self.assertNotEqual(policy.decision(self.query, p, self.pin, self.boot,
                                                500, False, False), 'ALLOW')


if __name__ == '__main__':
    unittest.main()
