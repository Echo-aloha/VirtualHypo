"""Strict, small B1-compatible offline Python snapshots and immutable evidence."""
import base64
import hashlib
import json
import os
import re
import sqlite3
import stat
import time
import uuid
from pathlib import Path

ROOT = Path('/var/lib/vh3receipts')
WORK = Path('/var/lib/vh3work')
SESSION = ROOT/'session'
APP = Path('/usr/local/lib/vh3d')
CONF = Path('/etc/vh3d')
SOCK = '/run/vh3d/supervisor.sock'
AGENT, TASK = 38101, 38102
OPS = {'projectV2', 'run', 'queryResult', 'queryExecution', 'ackArtifacts', 'cancel', 'finalize', 'queryCleanupReceipt',
       'maintenanceInspect', 'maintenanceAck', 'maintenanceFinalize', 'er2Inspect', 'er2Retire', 'er2Read'}
KEYS = {'platform','nodeId','vmId','configGeneration','resourcePolicyVersion','controllerInstanceId',
        'controllerEpoch','bootId','agentInstanceId','jobId','leaseId','attemptId','requestDigest'}
POLICY = {'platform':'linux', 'resourcePolicyVersion':1}

class Refusal(Exception):
    pass

def need(condition, code):
    if not condition:
        raise Refusal(code)

def now():
    return time.time_ns() // 1_000_000

def uid():
    return str(uuid.uuid4())

def valid(x):
    return type(x) is str and bool(re.fullmatch('[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}', x)) and uuid.UUID(x).int != 0

def encode(data):
    return json.dumps(data, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()

def sha(data):
    return hashlib.sha256(data).hexdigest()

def digest(value):
    return sha(encode(value))

def shape(obj, fields):
    need(type(obj) is dict and obj.keys() == set(fields), 'FIELDS')

def names(paths):
    used = {}
    for path in paths:
        need(type(path) is str and len(path) <= 120, 'PATH')
        parts = path.split('/')
        need(1 <= len(parts) <= 5, 'PATH')
        for i, part in enumerate(parts):
            need(re.fullmatch('[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,47}', part) and not part.endswith('.')
                 and not re.match(r'(?i)^(con|prn|aux|nul|com\d|lpt\d|node_modules|venv|__pycache__|credentials|private-evidence|id_rsa|id_ed25519)(\.|$)', part)
                 and not re.search(r'(?i)\.(key|pem|pfx|p12|kdbx)$',part), 'PATH')
            name = '/'.join(parts[:i+1])
            directory = i+1 < len(parts)
            prev = used.get(name.lower())
            need(prev is None or (directory and prev == (name, True)), 'COLLISION')
            used[name.lower()] = name, directory
    need(paths == sorted(paths), 'UNSORTED')

def snapshot(data, b):
    shape(data, {'request','snapshot'})
    r, files = data['request'], data['snapshot']
    shape(r, {'platform','profile','version','network','resourcePolicyVersion','configGeneration',
              'entrypoint','arguments','artifacts','timeoutSeconds','files'})
    need(digest(r) == b['requestDigest'], 'DIGEST')
    need(r['profile'] == 'linux-python-offline' and r['network'] == 'offline' and r['platform'] == 'linux'
         and type(r['version']) is int and r['version'] == 1
         and type(r['configGeneration']) is int and r['configGeneration'] == b['configGeneration']
         and type(r['resourcePolicyVersion']) is int and r['resourcePolicyVersion'] == 1, 'POLICY')
    need(type(r['timeoutSeconds']) is int and 1 <= r['timeoutSeconds'] <= 60, 'TIMEOUT')
    args = r['arguments']
    need(type(args) is list and len(args) <= 8 and all(type(a) is str and '\0' not in a
         and len(a.encode()) <= 128 for a in args), 'ARGS')
    need(type(files) is list and 1 <= len(files) <= 8 and type(r['artifacts']) is list
         and len(r['artifacts']) <= 2, 'LIMIT')
    content, manifest, paths, total = {}, [], [], 0
    for f in files:
        shape(f, {'path','content','size','sha256'})
        need(type(f['content']) is str and type(f['size']) is int and 0 <= f['size'] <= 3072, 'SIZE')
        raw = base64.b64decode(f['content'], validate=True)
        total += len(raw)
        need(total <= 4096 and len(raw) == f['size'] and sha(raw) == f['sha256']
             and base64.b64encode(raw).decode() == f['content'], 'INTEGRITY')
        manifest.append({k:f[k] for k in ('path','size','sha256')})
        paths.append(f['path'])
        content[f['path']] = raw
    names(paths)
    names(r['artifacts'])
    need(encode(r['files']) == encode(manifest) and r['entrypoint'] in paths
         and r['entrypoint'].endswith('.py'), 'ENTRY')
    return r, content

def durable(path, raw):
    temp = path.with_name(uid()+'.pending')
    with temp.open('xb') as f:
        f.write(raw)
        f.flush()
        os.fsync(f.fileno())
    temp.replace(path)
    fd = os.open(path.parent, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def protected(p):
    s = p.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1 and not s.st_mode & 0o077, 'ACL')

def initialize(root, pin, store):
    # Installer only. Normal startup never creates or resets a ledger.
    db = root / 'receipts.db'
    with db.open('xb'):
        pass
    os.chmod(db, 0o600)
    c = sqlite3.connect(db)
    try:
        c.executescript("""
        PRAGMA journal_mode=DELETE;
        PRAGMA synchronous=FULL;
        CREATE TABLE identity(instance TEXT PRIMARY KEY, binding TEXT NOT NULL);
        CREATE TABLE audit(seq INTEGER PRIMARY KEY,attempt TEXT NOT NULL,kind TEXT NOT NULL,
          ms INTEGER NOT NULL,body BLOB NOT NULL,chain TEXT NOT NULL UNIQUE,UNIQUE(attempt,kind));
        CREATE TRIGGER immutable BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'immutable'); END;
        CREATE TRIGGER preserve BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'preserve'); END;
        """)
        c.execute('INSERT INTO identity VALUES(?,?)',(store,digest(pin)))
        c.commit()
        durable(root/'head',encode([store,0,digest(pin)]))
    finally:
        c.close()

def check_session_mount():
    info = SESSION.lstat()
    # systemd may bind-mount ReadWritePaths over the original mount.
    fd = os.open(SESSION,os.O_DIRECTORY|os.O_NOFOLLOW|os.O_RDONLY)
    try:
        mount_id, = [line.split()[1] for line in Path('/proc/self/fdinfo/'+str(fd)).read_text().splitlines()
                     if line.startswith('mnt_id:')]
    finally:
        os.close(fd)
    mounts = [line.split(' - ') for line in Path('/proc/self/mountinfo').read_text().splitlines()
              if line.split()[0]==mount_id and line.split()[4] == str(SESSION)]
    need(SESSION.resolve()==SESSION and stat.S_ISDIR(info.st_mode) and info.st_uid==0
         and not info.st_mode & 0o077 and len(mounts)==1, 'SESSION_MOUNT')
    left,right = mounts[0]
    opts = set(left.split()[5].split(',')+right.split()[2].split(','))
    fs = os.statvfs(SESSION)
    need(right.split()[0]=='tmpfs' and {'rw','nosuid','nodev','noexec','noswap'}<=opts
         and fs.f_blocks*fs.f_frsize==64*1024**2, 'SESSION_MOUNT')

def open_session(pin, instance, boot):
    from project_store import provision, DB
    check_session_mount()
    anchor = ROOT/'session.head'
    protected(anchor)
    sid,n,h,previous = json.loads(anchor.read_bytes())
    need(sid==instance and type(n) is int and n>0 and re.fullmatch('[0-9a-f]{64}',h)
         and valid(boot) and (previous is None or valid(previous)), 'SESSION_ANCHOR')
    if previous != boot:
        # A service restart, unmount or missing file within this boot cannot reset the ledger.
        need(not any(SESSION.iterdir()), 'STALE_SESSION')
        initialize(SESSION,pin,sid)
        for name in ('cycle.head','head'):
            durable(SESSION/name,encode([sid,n,h]))
        provision()
        durable(anchor,encode([sid,n,h,boot]))
    protected(DB)
    store = Store(SESSION,pin,sid)
    need((store.seq,store.chain)==(n,h),'SESSION_ANCHOR')
    store.session = (anchor,boot)
    return store

class Store:
    """One writer. An out-of-transaction head mismatch always fences new work."""
    def __init__(self, root, pin, instance):
        self.path = root/'receipts.db'
        self.head = root/'head'
        self.instance, self.base = instance, digest(pin)
        protected(self.path)
        protected(self.head)
        self.file_id = self.path.stat().st_ino
        self.db = sqlite3.connect(self.path.as_uri()+'?mode=rw',uri=True,timeout=1,check_same_thread=False)
        self.db.execute('PRAGMA synchronous=FULL')
        self.db.execute('PRAGMA trusted_schema=OFF')
        self.verify()

    def _stamp(self):
        st = self.path.stat()
        need(st.st_ino == self.file_id, 'STORE')
        return (self.db.execute('PRAGMA data_version').fetchone()[0], self.db.total_changes,
                st.st_size, st.st_mtime_ns, st.st_ctime_ns)

    def verify(self):
        protected(self.path)
        protected(self.head)
        c = self.db
        if hasattr(self,'session'):
            anchor,boot = self.session
            protected(anchor)
            need(anchor.read_bytes()==encode([self.instance,self.seq,self.chain,boot]),'SESSION_ANCHOR')
        stamp = self._stamp()
        if hasattr(self,'_verified'):
            need(stamp==self._verified and self.head.read_bytes()==encode([self.instance,self.seq,self.chain])
                 and c.execute('SELECT seq,chain FROM audit ORDER BY seq DESC LIMIT 1').fetchone()==
                 ((self.seq,self.chain) if self.seq>self._floor else None),'HIGH_WATER')
            return
        need(c.execute('PRAGMA quick_check').fetchall() == [('ok',)]
             and c.execute('SELECT * FROM identity').fetchall() == [(self.instance,self.base)], 'STORE')
        seq, chain = 0, self.base
        # A maintenance-sealed cycle carries the SAME ledger identity and a monotonic floor.
        floor=self.path.with_name('cycle.head')
        if os.path.lexists(floor):
            protected(floor)
            sid,seq,chain=json.loads(floor.read_bytes())
            need(sid==self.instance and type(seq) is int and seq>0 and
                 re.fullmatch('[0-9a-f]{64}',chain),'HIGH_WATER')
        self._floor=seq
        self._replay={}
        for i,a,k,t,v,h in c.execute('SELECT * FROM audit ORDER BY seq'):
            need(i == seq+1 and h == digest([chain,i,a,k,t,sha(v)]), 'CHAIN')
            if k=='intent':
                self._remember(json.loads(v))
            seq, chain = i,h
        need(self.head.read_bytes() == encode([self.instance,seq,chain]), 'HIGH_WATER')
        need(stamp==self._stamp(),'STORE_CHANGED')
        self.seq,self.chain,self._verified = seq,chain,stamp
        self._current = self._unresolved()

    def add(self, attempt, kind, value, *, before_insert=None):
        self.verify()
        raw,t,n = encode(value),now(),self.seq+1
        h = digest([self.chain,n,attempt,kind,t,sha(raw)])
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            self.verify()
            if before_insert is not None:
                before_insert()
            self.db.execute('INSERT INTO audit VALUES(?,?,?,?,?,?)',(n,attempt,kind,t,raw,h))
            need(self.db.execute('SELECT * FROM audit WHERE seq=?',(n,)).fetchone()==(n,attempt,kind,t,raw,h),'CHAIN')
        stamp=self._stamp()
        need(stamp[:2]==(self._verified[0],self._verified[1]+1),'STORE_CHANGED')
        durable(self.head,encode([self.instance,n,h]))
        if hasattr(self,'session'):
            anchor,boot = self.session
            durable(anchor,encode([self.instance,n,h,boot]))
        self.seq,self.chain,self._verified=n,h,stamp
        self.verify()
        if kind=='intent':
            self._remember(value)
        if kind in ('intent','fault'):
            self._current=attempt
        elif kind in ('receipt','bootRetirement'):
            row=self.record(attempt)
            if kind=='bootRetirement' or 'bootRetirement' in row:
                self._current=self._unresolved()
            elif self._current==attempt and value.get('success') is True and 'fault' not in row:
                self._current=None

    def record(self, attempt):
        return {k:json.loads(v) for k,v in self.db.execute(
            'SELECT kind,body FROM audit WHERE attempt=? ORDER BY seq',(attempt,))}

    def _remember(self, value):
        b=value.get('binding',{})
        for k in ('jobId','leaseId'):
            self._replay[(k,b.get(k))] = b.get('attemptId') if k=='jobId' else None

    def attempt_for(self, job):
        # Reuse the verified replay index. A lookup must never scan audit history.
        return self._replay.get(('jobId',job))

    def seen(self, job, lease=None):
        if hasattr(self,'_replay'):
            return (('jobId',job) in self._replay or ('jobId',None) in self._replay or
                    (lease is not None and (('leaseId',lease) in self._replay or ('leaseId',None) in self._replay)))
        # A missing identity is unsafe too. Keep replay checks even after payload release.
        return self.db.execute("""
            SELECT 1 FROM audit WHERE kind='intent' AND (
              coalesce(json_extract(CAST(body AS TEXT),'$.binding.jobId')=?,1)
              OR (? IS NOT NULL AND coalesce(json_extract(CAST(body AS TEXT),'$.binding.leaseId')=?,1)))
            LIMIT 1""",(job,lease,lease)).fetchone() is not None

    def unresolved(self):
        if hasattr(self,'_current'):
            return self._current
        return self._unresolved()

    def _unresolved(self):
        # The chain is checked by verify(). Do not load every finished task's body.
        candidates = self.db.execute("""
            SELECT i.attempt FROM audit AS i
            LEFT JOIN audit AS r ON r.attempt=i.attempt AND r.kind='receipt'
            WHERE i.kind='intent' AND (
              json_type(CAST(r.body AS TEXT),'$.success') IS NOT 'true'
              OR EXISTS (SELECT 1 FROM audit AS x WHERE x.attempt=i.attempt
                         AND x.kind IN ('fault','bootRetirement')))
            ORDER BY i.seq""")
        for a, in candidates:
            row = self.record(a)
            if 'bootRetirement' in row:
                from er2_recovery import validated
                need(validated(a, row), 'INVALID_RETIREMENT')
                continue
            if row.get('receipt',{}).get('success') is not True or 'fault' in row:
                return a
        return None
