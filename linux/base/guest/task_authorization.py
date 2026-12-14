"""Additional local authorization for the existing D1 execution-intent commit.

No wire operations or alternate execution path. Local issuance only. The service has already
authenticated the request and checked the permanent ceiling. A short grant
can only narrow that ceiling. Root policy updates use an exclusive flock on
the same directory. The shared lock lasts through the durable intent commit.
"""
from contextlib import contextmanager
from pathlib import Path
import fcntl
import json
import os
import re
import stat
import sys

from d_model import ROOT, CONF, KEYS, durable, uid, digest, encode, need, now, protected, shape, valid
import c1_probe as wire

MODE = CONF / 'task-admission.json'
MAX_SCOPES = 12


def _read(path):
    protected(path)
    need(0 < path.stat().st_size <= 4096, 'POLICY_SIZE')
    return wire.decode(path.read_bytes())


def _absent(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return True
    return False


def _sha(s):
    return type(s) is str and bool(re.fullmatch('[0-9a-f]{64}', s))


def _mode():
    p = _read(MODE)
    shape(p, ['version', 'policyId', 'deploymentId', 'storeId', 'scopes'])
    scopes = p['scopes']
    need(type(p['version']) is int and p['version'] == 2 and
         all(valid(p[k]) for k in ('policyId','deploymentId','storeId')) and
         type(scopes) is dict and len(scopes) <= MAX_SCOPES, 'POLICY')
    for name, ref in scopes.items():
        shape(ref, ['id', 'sha256'])
        need(_sha(name) and valid(ref['id']) and _sha(ref['sha256']), 'POLICY')
    need(len({x['id'] for x in scopes.values()}) == len(scopes), 'POLICY')
    return p


@contextmanager
def _exclusive():
    need(os.geteuid() == 0, 'ADMIN')
    fd = os.open(CONF, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        need(info.st_uid == 0 and not info.st_mode & 0o022, 'POLICY_ROOT')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield fd
    finally:
        os.close(fd)


def initialize_policy():
    with _exclusive() as fd:
        path = CONF/'binding.json'
        info = path.lstat()
        need(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and
             not info.st_mode & 0o022 and info.st_nlink == 1, 'PIN')
        pin = wire.decode(path.read_bytes())
        wire.validate_binding(pin)
        sid = (CONF/'store.id').read_text()
        need(valid(sid) and _absent(MODE), 'POLICY_EXISTS')
        with MODE.open('xb') as out:
            os.fchmod(out.fileno(), 0o600)
            out.write(encode(dict(version=2, policyId=uid(), deploymentId=pin['deploymentId'],
                                  storeId=sid, scopes={})))
            out.flush()
            os.fsync(out.fileno())
        os.fsync(fd)


def issue_local(request_digest, epoch, seconds):
    """The administrator registers a new request scope while the supervisor is stopped."""
    from d_model import SOCK, ROOT
    with _exclusive() as fd:
        need(_absent(Path(SOCK)) and _sha(request_digest) and type(seconds) is int and
             1 <= seconds <= 900, 'ISSUE_SCOPE')
        policy, ceiling = _mode(), _read(CONF/'dev-permit.json')
        writer = _read(ROOT/'writer.json')
        wire.validate_binding(writer)
        need(policy['deploymentId'] == writer['deploymentId'] and
             policy['storeId'] == (CONF/'store.id').read_text() and
             type(epoch) is int and writer['controllerEpoch'] <= epoch < 2**53 and
             len(policy['scopes']) < MAX_SCOPES and request_digest not in policy['scopes'] and
             ceiling['type'] == 'PERMANENT' and ceiling['scope'] == 'linux-dev' and
             _absent(CONF/'dev.pause') and _absent(CONF/'dev.revoked'), 'ISSUE_SCOPE')
        at, key = now(), uid()
        grant = dict(id=key, type='ONE_SHOT', policyId=policy['policyId'],
                     deploymentId=policy['deploymentId'], storeId=policy['storeId'],
                     vmId=writer['vmId'], nodeId=writer['nodeId'], configGeneration=writer['configGeneration'],
                     subject=ceiling['id'], ceilingDigest=digest(ceiling), operation='run',
                     profile='linux-python-offline', requestDigest=request_digest, epoch=epoch,
                     issued=at, expires=at+seconds*1000, production=False)
        with (CONF/('task-'+key+'.json')).open('xb') as out:
            os.fchmod(out.fileno(), 0o600)
            out.write(encode(grant))
            out.flush()
            os.fsync(out.fileno())
        os.fsync(fd)
        policy['scopes'][request_digest] = dict(id=key, sha256=digest(grant))
        need(len(encode(policy)) <= 4096, 'POLICY_SIZE')
        os.umask(0o077)
        durable(MODE, encode(policy))
        need(_mode() == policy, 'PUBLISH')
        return grant


def consumption(db, key):
    found = None
    for attempt, body in db.execute("SELECT attempt,body FROM audit WHERE kind='intent'"):
        row = json.loads(body)
        if 'oneShot' in row:
            receipt = row['oneShot']
            shape(receipt, ['id','digest','policyId'])
            need(valid(receipt['id']) and _sha(receipt['digest']) and valid(receipt['policyId']), 'HISTORY')
            if receipt['id'] == key:
                need(found is None and valid(attempt), 'HISTORY')
                found = attempt
    return found


def _one_shot(policy, binding, permanent, db, at):
    ref = policy['scopes'][binding['requestDigest']]
    key = ref['id']
    grant = _read(CONF/('task-'+key+'.json'))
    shape(grant, ['id','type','policyId','deploymentId','storeId','vmId','nodeId','configGeneration',
                  'subject','operation','profile','ceilingDigest','requestDigest','epoch',
                  'issued','expires','production'])
    need(digest(grant) == ref['sha256'] and grant['id'] == key and
         key not in (permanent['id'],policy['policyId']) and grant['production'] is False and
         grant['operation'] == 'run' and grant['type'] == 'ONE_SHOT' and
         grant['profile'] == 'linux-python-offline' and grant['subject'] == permanent['id'] and
         grant['ceilingDigest'] == digest(permanent) and
         all(grant[k] == policy[k] for k in ('policyId','deploymentId','storeId')) and
         all(encode(grant[k]) == encode(binding[k]) for k in
             ('vmId','nodeId','configGeneration','requestDigest')) and
         encode(grant['epoch']) == encode(binding['controllerEpoch']), 'GRANT_SCOPE')
    need(type(grant['issued']) is int and type(grant['expires']) is int and
         0 < grant['issued'] <= at < grant['expires'] <= grant['issued'] + 900000, 'GRANT_TIME')
    need(_absent(CONF / ('task-revoked-' + key)), 'GRANT_REVOKED')
    need(_absent(ROOT/('spent-'+key)) and consumption(db, key) is None, 'GRANT_CONSUMED')
    return dict(id=key, digest=digest(grant), policyId=policy['policyId']), grant['expires']


def _verify_writer(b, writer, pin, boot):
    wire.validate_binding(writer)
    for name in ('vmId', 'nodeId', 'deploymentId', 'serviceId', 'configGeneration'):
        need(encode(writer[name]) == encode(pin[name]), 'WRITER_TARGET')
    for name in ('vmId', 'nodeId', 'configGeneration', 'controllerEpoch', 'controllerInstanceId'):
        need(encode(b[name]) == encode(writer[name]), 'STALE_GRANT')
    need(valid(boot) and b['bootId'] == boot, 'BOOT_CHANGED')


def project_policy(expected, request_digest):
    # Projects use the permanent offline profile. Never stage a reserved ONE_SHOT request.
    with _exclusive():
        policy = _mode()
        need(digest(policy)==expected and request_digest not in policy['scopes'],'PROJECT_POLICY')


def startup_policy():
    """No default. A broken mode leaves reads available and new intents closed."""
    try:
        return digest(_mode())
    except Exception:
        return None


def revoke_local(permit_id):
    """Administrator-only durable tombstone. Never called by the endpoint."""
    need(os.geteuid() == 0 and valid(permit_id), 'ADMIN')
    fd = os.open(CONF, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        need(info.st_uid == 0 and not info.st_mode & 0o022, 'POLICY_ROOT')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        need(any(r['id'] == permit_id for r in _mode()['scopes'].values()), 'UNKNOWN_GRANT')
        marker = os.open('task-revoked-' + permit_id,
                         os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
        try:
            os.fsync(marker)
        finally:
            os.close(marker)
        os.fsync(fd)
    finally:
        os.close(fd)


@contextmanager
def authorize_intent(store, attempt, value, pin, boot, ceiling, deadline, mode_digest):
    """Caller holds the supervisor lock and commits only the yielded intent."""
    reason = 'POLICY_UNAVAILABLE'
    try:
        directory = CONF.lstat()
        need(stat.S_ISDIR(directory.st_mode) and directory.st_uid == 0 and
             not directory.st_mode & 0o022, 'POLICY_ROOT')
        fd = os.open(CONF, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
            policy = _mode()
            need(digest(policy) == mode_digest, 'POLICY_CHANGED')
            b = value['binding']
            shape(b, KEYS)
            need(attempt == b['attemptId'] and valid(attempt) and valid(value['requestId']) and
                 policy['storeId'] == store.instance and
                 policy['deploymentId'] == pin['deploymentId'], 'INTENT_TARGET')
            _verify_writer(b, _read(ROOT/'writer.json'), pin,
                           boot)
            permanent = _read(CONF/'dev-permit.json')
            need(encode(permanent) == encode(ceiling) and permanent['type'] == 'PERMANENT' and permanent['scope'] == 'linux-dev' and
                 valid(permanent['id']) and _absent(CONF/'dev.pause') and
                 _absent(CONF/'dev.revoked'), 'DEV_SCOPE')
            checked = dict(value)
            need('oneShot' not in checked, 'INTENT_FIELDS')
            if b['requestDigest'] in policy['scopes']:
                receipt, expires = _one_shot(policy, b, permanent, store.db, now())
                checked['oneShot'] = receipt
                need(now() < expires, 'GRANT_TIME')
            need(type(deadline) is int and now() < deadline, 'DEADLINE')
            reason = None
            # Rechecked under the SQLite write reservation before inserting.
            def check_time():
                t = now()
                need(t < deadline, 'DEADLINE')
                if 'oneShot' in checked:
                    need(t < expires, 'GRANT_TIME')
                    # Reserve before intent. A crash may burn one grant, never resurrect it.
                    spent = ROOT/('spent-'+checked['oneShot']['id'])
                    need(_absent(spent),'GRANT_CONSUMED')
                    durable(spent,encode(checked['oneShot']))
                    need(now()<min(deadline,expires),'GRANT_TIME')
            yield checked, check_time
        finally:
            os.close(fd)
    except Exception as error:
        if reason:
            from d_model import Refusal
            if isinstance(error, Refusal) and re.fullmatch('[A-Z][A-Z0-9_]{0,47}', str(error)):
                reason = str(error)
            # No request bodies, principals, tokens, paths or tracebacks.
            print(json.dumps({'event':'ADMISSION_DENIED','stage':'BEFORE_INTENT',
                              'reason':reason[:48], 'at':now(),
                              'attempt':attempt if valid(attempt) else None}),
                  file=sys.stderr, flush=True)
        raise
