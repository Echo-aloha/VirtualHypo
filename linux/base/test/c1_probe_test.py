"""Run inside the approved Linux copy only. No VSOCK listener or VM operation."""
import sys
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "guest"))
import c1_probe as p


class Contract(unittest.TestCase):
    def test_contract(self):
        pin = {k: str(uuid.uuid4()) for k in ("nodeId", "deploymentId", "controllerInstanceId", "vmId")}
        pin.update(controllerEpoch=3, configGeneration=1, serviceId=p.SERVICE)
        p.validate_binding(pin)
        now = time.time_ns() // 1_000_000
        who = {k: str(uuid.uuid4()) for k in p.GUEST}
        q = dict(major=3, minor=0, op="hello", requestId=str(uuid.uuid4()), deadlineUtc=now+5000,
                 payload={}, binding=pin)
        key = bytes(range(32))
        self.assertEqual(q, p.unpack(key, p.pack(key, q, "host")[4:]))
        with self.assertRaises(ValueError):
            p.unpack(key, p.pack(key, q, "guest")[4:])
        seen = {}
        with patch.object(p, "network", return_value=dict(offline=True)):
            self.assertEqual(p.response(q, pin, who, seen, now)["binding"], {**pin, **who})
            with self.assertRaises(ValueError):
                p.response(q, pin, who, seen, now)
        for change in (dict(op="run"), dict(major=2), dict(deadlineUtc=now),
                       dict(binding={**pin, "controllerEpoch": 2}), dict(op="ping"),
                       dict(payload={"cmd": "forbidden"})):
            with self.assertRaises(ValueError):
                p.response({**q, **change}, pin, who, {}, now)


if __name__ == "__main__":
    unittest.main()
