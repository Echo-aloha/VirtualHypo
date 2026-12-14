"""Guest-local decision-store integration, isolated from all service paths and keys."""
from pathlib import Path
import json
import os
import sqlite3
import sys
import tempfile
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'guest'))
import maint_permit as policy


def check(value):
    if not value:
        raise RuntimeError('LOCAL_POLICY')


def exercise(base):
    # This process never imports the listener. Only synthetic records on tmpfs.
    policy.POLICY = base
    policy.STATE = base/'fixture.sqlite'
    db = sqlite3.connect(policy.STATE)
    try:
        db.executescript((Path(__file__).resolve().parents[1]/'guest/maint-audit.sql').read_text())
    finally:
        db.close()
    boot = str(uuid.uuid4())
    pin = {k:str(uuid.uuid4()) for k in ('nodeId','serviceId','vmId','deploymentId')}
    now = time.time_ns()//1000000
    fields = dict(protocol=policy.PROTOCOL, target=pin, op='maintenanceStatus',
                  principal=policy.PRINCIPAL, expectedBoot=boot)
    rows = []

    def record(start,end):
        p = dict(fields, permitId=str(uuid.uuid4()), requestId=str(uuid.uuid4()), issued=start, expires=end)
        policy.publish(p)
        return {k:p[k] for k in policy.FIELDS} | {'deadlineUtc':now+9000}

    def expect(q,reason):
        try:
            policy.authorize(q,pin,boot,json.loads)
        except ValueError as problem:
            check(str(problem) == 'DENIED' and reason != 'ALLOW')
        else:
            check(reason == 'ALLOW')
        rows.append((reason,))
        c = sqlite3.connect(policy.STATE.as_uri()+'?mode=ro',uri=True)
        try:
            check(c.execute('SELECT reason FROM decisions ORDER BY rowid').fetchall() == rows)
        finally:
            c.close()

    query = record(now,now+12000)
    expect(dict(query,target={}), 'TARGET')
    expect(dict(query,principal='fixture'), 'IDENTITY')
    expect(dict(query,op='verifyInstallation'), 'BINDING')
    expect(query,'ALLOW')
    expect(query,'CONSUMED')
    expired = record(now-4000,now-1)
    expect(expired,'WINDOW')
    expect(expired,'WINDOW')
    cancelled = record(now,now+12000)
    policy.publish(cancelled,revoke=True)
    expect(cancelled,'REVOKED')
    print('LOCAL_POLICY_ONLY',len(rows),flush=True)


if __name__ == '__main__':
    check(os.geteuid()==0 and Path('/run').is_mount())
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix='vh3-m2-',dir='/run') as tmp:
        exercise(Path(tmp))
