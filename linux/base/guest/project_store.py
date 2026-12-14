"""Version 2 staging. Only the authenticated supervisor opens this database."""
import zlib
import base64
import hashlib
import json
import os
import re
import shutil
import sqlite3
from pathlib import Path
from contextlib import contextmanager
from d_model import ROOT, KEYS, encode, digest, sha, shape, names, need, valid, now, protected

DB = ROOT/'session'/'projects-v2.sqlite'
CHUNK, MAX, HEADER, OUTPUT = 196608, 8388608, 131072, 4194304
SCHEMA = (
    'CREATE TABLE uploads(id TEXT PRIMARY KEY,scope BLOB UNIQUE,writer BLOB,pos INTEGER,sealed INTEGER,expires INTEGER) STRICT',
    'CREATE TABLE chunks(id TEXT,pos INTEGER,data BLOB,sum TEXT,PRIMARY KEY(id,pos)) STRICT',
    'CREATE TABLE artifacts(attempt TEXT,path TEXT,pos INTEGER,data BLOB,sum TEXT,PRIMARY KEY(attempt,path,pos)) STRICT'
)

def provision():
    fd = os.open(DB, os.O_CREAT|os.O_EXCL|os.O_WRONLY, 0o600)
    os.close(fd)
    db = sqlite3.connect(DB)
    try:
        with db:
            db.execute('BEGIN IMMEDIATE')
            for sql in SCHEMA:
                db.execute(sql)
            db.execute('PRAGMA user_version=2')
    finally:
        db.close()

@contextmanager
def opened():
    protected(DB)
    db = sqlite3.connect(DB.as_uri()+'?mode=rw', uri=True, timeout=1)
    try:
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('PRAGMA synchronous=FULL')
        need(db.execute('PRAGMA user_version').fetchone() == (2,) and
             set(db.execute("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL")) == {(x,) for x in SCHEMA}, 'SPOOL_SCHEMA')
        with db:
            db.execute('BEGIN IMMEDIATE')
            yield db
    finally:
        db.close()

SPOOL_LIMIT = 32*1024**2

def allocation(db):
    pages, idle, size = (db.execute('PRAGMA '+k).fetchone()[0]
                         for k in ('page_count','freelist_count','page_size'))
    need(0 <= idle <= pages and size > 0, 'SPOOL_CAPACITY')
    return (pages-idle)*size, idle*size

def capacity(db):
    used, _ = allocation(db)
    need(used < SPOOL_LIMIT and shutil.disk_usage(DB.parent).free > 12*1024**2 and shutil.disk_usage(ROOT).free > 160*1024**2, 'SPOOL_CAPACITY')

def storage():
    with opened() as db:
        free=shutil.disk_usage(ROOT).free
        n=DB.stat().st_size
        used,reusable=allocation(db)
        aux=[p.stat().st_size if p.exists() else 0 for p in (Path(str(DB)+s) for s in ('-wal','-shm','-journal'))]
        scalar=lambda sql: db.execute(sql).fetchone()[0]
        return dict(dbBytes=n,sidecars=aux,available=free,observedAt=now(),
                    warning=used>24*1024**2 or free<256*1024**2 or shutil.disk_usage(DB.parent).free<=12*1024**2,
                    reusable=reusable,
                    sealed=scalar('SELECT count(*) FROM uploads WHERE sealed=1'),
                    incomplete=scalar('SELECT count(*) FROM uploads WHERE sealed=0'),
                    artifactBytes=scalar('SELECT coalesce(sum(length(data)),0) FROM artifacts'),
                    receiptReferences=scalar('SELECT count(distinct attempt) FROM artifacts'),
                    previewBytes=db.execute('SELECT coalesce(sum(pos),0) FROM uploads WHERE sealed=0 AND expires<=?',(now(),)).fetchone()[0])

def hexdigest(x):
    return type(x) is str and re.fullmatch('[0-9a-f]{64}', x)

def describe(p):
    shape(p, ['count','size','sha256'])
    need(type(p['count']) is int and 1 <= p['count'] <= 512 and type(p['size']) is int
         and 5 <= p['size'] <= MAX+HEADER+4 and hexdigest(p['sha256']), 'PROJECT_LIMIT')

def scope(b, current, ref):
    shape(b, ['jobId','uploadId','requestDigest','projectDigest'])
    need(valid(b['jobId']) and valid(b['uploadId']) and hexdigest(b['requestDigest']) and
         hexdigest(b['projectDigest']), 'PROJECT_BINDING')
    session = {k:v for k,v in current.items() if k not in ('controllerEpoch','controllerInstanceId')}
    return dict(binding=b, session=session, development=ref)

def take(db, key, pos, length):
    while length:
        start = pos//CHUNK*CHUNK
        row = db.execute('SELECT data,sum FROM chunks WHERE id=? AND pos=?', (key,start)).fetchone()
        need(row and sha(row[0]) == row[1], 'CHUNK_CORRUPT')
        data = row[0][pos-start:pos-start+length]
        need(data, 'TRUNCATED')
        yield data
        pos += len(data)
        length -= len(data)

def verify(db, key, p, dest=None):
    describe(p)
    total = hashlib.sha256()
    def read(pos,n):
        data = b''.join(take(db,key,pos,n))
        total.update(data)
        return data
    n = int.from_bytes(read(0,4),'big')
    need(0 < n <= HEADER and 4+n <= p['size'], 'HEADER_SIZE')
    raw = read(4,n)
    files = json.loads(raw)
    need(type(files) is list and len(files) == p['count'] and encode(files) == raw,'MANIFEST')
    paths = [x['path'] for x in files]
    names(paths)
    need(all(not re.search(r'(?i)^(build|dist|target|out|coverage|vendor|cache|secrets?|tokens?|passwords?|auth|login-information|id_ecdsa|id_dsa)(\.|$)|\.(pyc|pyo|log|vhdx?|avhdx|sqlite3?|db|jks|keystore|p8|der|crt|cer|credential\.xml)$', part)
             for name in paths for part in name.split('/')), 'EXCLUDED_PATH')
    pos = 4+n
    for f in files:
        shape(f,['path','size','sha256'])
        size = f['size']
        need(type(size) is int and 0 <= size <= MAX and pos+size <= p['size'] and
             pos+size-4-n <= MAX and hexdigest(f['sha256']), 'FILE_SIZE')
        h = hashlib.sha256()
        out = None
        if dest is not None:
            path = dest/f['path']
            path.parent.mkdir(parents=True,exist_ok=True)
            out = path.open('xb')
        try:
            for data in take(db,key,pos,size):
                h.update(data)
                total.update(data)
                if out is not None:
                    out.write(data)
            need(h.hexdigest() == f['sha256'], 'FILE_DIGEST')
            if out is not None:
                os.fchmod(out.fileno(),0o444)
        finally:
            if out is not None:
                out.close()
        pos += size
    need(pos == p['size'] and total.hexdigest() == p['sha256'], 'PROJECT_DIGEST')
    return paths

def unpack(x,size,pos):
    packed='codec' in x
    shape(x,['offset','index','length','data','sha256']+(['codec'] if packed else []))
    at,n=x['offset'],x['length']
    need(type(at) is int and type(x['index']) is int and 0<=at<=pos and at==x['index']*CHUNK
         and type(n) is int and n==min((8 if packed else 1)*CHUNK,size-at)
         and n>0 and type(x['data']) is str and len(x['data'])<=4*(CHUNK//3),'OFFSET')
    raw=base64.b64decode(x['data'],validate=True)
    need(base64.b64encode(raw).decode()==x['data'],'BLOCK_DATA')
    if packed:
        need(at>0 and n>CHUNK and x['codec']=='deflate','CODEC')
        decoder=zlib.decompressobj(-15)
        raw=decoder.decompress(raw,n+1)
        need(decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail,'DEFLATE')
    need(len(raw)==n and sha(raw)==x['sha256'],'BLOCK_DIGEST')
    return raw

def temporary_writer(current):
    return encode(dict(**current, temporaryVersion=2))

def reap_inputs(db, store, t):
    # Called only under the supervisor lock with no work, child or unresolved attempt.
    # A sealed upload with no RUN_INTENT is still a transfer side effect.
    for key, scope_raw, writer in db.execute('SELECT id,scope,writer FROM uploads WHERE expires<=?',(t,)).fetchall():
        if json.loads(writer).get('temporaryVersion') != 2:
            continue
        b = json.loads(scope_raw)['binding']
        need(valid(key) and key==b['uploadId'] and valid(b['jobId']), 'PROJECT_BINDING')
        if not store.seen(b['jobId']):
            db.execute('DELETE FROM chunks WHERE id=?',(key,))
            db.execute('DELETE FROM uploads WHERE id=?',(key,))

def receive(p,current,store):
    action,b = p['action'],p['binding']
    fields = {'open':['project'],'put':['block'],'seal':[],'discard':[]}
    need(type(action) is str and action in fields,'ACTION')
    shape(p, ['action','binding','development'] + fields[action])
    base = scope(b,current,p['development'])
    key = b['uploadId']
    with opened() as db:
        if action == 'discard':
            # Same supervisor lock, permit and empty-work checks as open.
            # Never reclaim a job the execution ledger has seen, even after ACK.
            need(not store.unresolved() and not store.seen(b['jobId']), 'RETAIN')
            row = db.execute('SELECT scope,writer FROM uploads WHERE id=?',(key,)).fetchone()
            if row:
                anchor,writer = map(json.loads,row)
                project = anchor['project']
                describe(project)
                if current['controllerEpoch'] > writer['controllerEpoch']:
                    # A successor may clean the same Boot/Agent after takeover.
                    writer.update(controllerEpoch=current['controllerEpoch'],
                                  controllerInstanceId=current['controllerInstanceId'])
                need(project['sha256']==b['projectDigest'] and encode(anchor)==encode(dict(**base,project=project))
                     and encode(writer)==temporary_writer(current), 'STALE_TRANSFER')
                db.execute('DELETE FROM chunks WHERE id=?',(key,))
                db.execute('DELETE FROM uploads WHERE id=?',(key,))
            need(not db.execute('SELECT 1 FROM chunks WHERE id=?',(key,)).fetchone(), 'RETAIN')
            return dict(offset=0,discarded=True,sha256=b['projectDigest'])
        t = now()
        if action == 'open':
            # Caller proved no unresolved intent, empty work volume and idle supervisor.
            reap_inputs(db,store,t)
        capacity(db)
        row = db.execute('SELECT scope,writer,pos,sealed,expires FROM uploads WHERE id=?',(key,)).fetchone()
        if not row:
            need(action == 'open' and db.execute('SELECT count(*) FROM uploads WHERE sealed=0').fetchone()[0]<64,'NO_UPLOAD')
            project = p['project']
            describe(project)
            need(project['sha256']==b['projectDigest'],'PROJECT_DIGEST')
            row = (encode(dict(**base,project=project)),temporary_writer(current),0,0,t+86400000)
            db.execute('INSERT INTO uploads VALUES(?,?,?,?,?,?)',(key,*row))
        anchor,writer,pos,sealed,expires = row
        project = json.loads(anchor)['project']
        need(expires>t and encode(dict(**base,project=project))==anchor and
             (writer==temporary_writer(current) or (action=='open' and
              current['controllerEpoch']>json.loads(writer)['controllerEpoch'])), 'STALE_TRANSFER')
        if action=='open':
            need(encode(project)==encode(p['project']),'PROJECT_DIGEST')
            for _ in take(db,key,0,pos):
                pass
        elif action=='put':
            x = p['block']
            raw=unpack(x,project['size'],pos)
            for i in range(0,len(raw),CHUNK):
                at=x['offset']+i
                part=raw[i:i+CHUNK]
                if at<pos:
                    need(db.execute('SELECT data,sum FROM chunks WHERE id=? AND pos=?',(key,at)).fetchone()
                         == (part,sha(part)),'BLOCK_CONFLICT')
                else:
                    need(not sealed and at==pos,'SEALED')
                    db.execute('INSERT INTO chunks VALUES(?,?,?,?)',(key,at,part,sha(part)))
                    pos+=len(part)
        else:
            need(pos==project['size'],'INCOMPLETE')
            verify(db,key,project)
            sealed = 1
        db.execute('UPDATE uploads SET writer=?,pos=?,sealed=? WHERE id=?',(temporary_writer(current),pos,sealed,key))
        return dict(offset=pos,sealed=bool(sealed),sha256=project['sha256'])

def tool_profile(r):
    if r['profile']=='linux-python-offline':
        need(r['entrypoint'].endswith('.py'),'ENTRYPOINT')
        return 60
    ext = {'python':r'.*\.py','node':r'.*\.(js|mjs|cjs)','bash':r'.*\.sh',
           'c':r'.*\.c','cpp':r'.*\.(cc|cpp|cxx)','make':'Makefile'}
    lang = r['language']
    build = lang in ('c','cpp','make')
    need(r['profile']=='linux-tools-offline' and type(lang) is str and lang in ext and
         re.fullmatch(ext[lang],r['entrypoint']) and
         r['resourceProfile']==('build' if build else 'dev'),'TOOL_PROFILE')
    return 300 if build else 120

class Sealed:
    def __init__(self,data,b,current,ref):
        shape(data,['request','snapshot'])
        r,link = data['request'],data['snapshot']
        shape(link,['uploadId','requestDigest'])
        shape(r,['platform','profile','version','network','resourcePolicyVersion','configGeneration',
                 'entrypoint','arguments','artifacts','timeoutSeconds','project']+
              (['language','resourceProfile'] if r.get('profile')=='linux-tools-offline' else []))
        need(digest(r)==link['requestDigest']==b['requestDigest'] and r['platform']=='linux' and
             r['network']=='offline' and
             encode([r['version'],r['configGeneration'],r['resourcePolicyVersion']])==
             encode([2,b['configGeneration'],1]) and type(r['timeoutSeconds']) is int and
             1<=r['timeoutSeconds']<=tool_profile(r) and type(r['arguments']) is list and len(r['arguments'])<=8 and
             all(type(x) is str and '\0' not in x and len(x.encode())<=128 for x in r['arguments']) and
             type(r['artifacts']) is list and len(r['artifacts'])<=8,'PROJECT_PROFILE')
        names(r['artifacts'])
        self.key = link['uploadId']
        self.project = r['project']
        binding = dict(**link,jobId=b['jobId'],projectDigest=self.project['sha256'])
        self.anchor = encode(dict(**scope(binding,current,ref),project=self.project))
        self.writer = temporary_writer(current)
        need(r['entrypoint'] in self.materialize(None),'ENTRYPOINT')

    def materialize(self,dest):
        with opened() as db:
            row = db.execute('SELECT scope,writer,sealed,expires FROM uploads WHERE id=?',(self.key,)).fetchone()
            need(row and row[:3]==(self.anchor,self.writer,1) and row[3]>now(),'NO_SEAL')
            return verify(db,self.key,self.project,dest)

def archive(job,paths,task):
    files,manifest,total = [],[],0
    with opened() as db:
        capacity(db)
        for name in paths:
            dest = job/'out'/name
            if not dest.exists():
                files.append(dict(path=name,missing=True))
                manifest.append(dict(path=name,status='MISSING'))
                continue
            with dest.open('rb') as stream:
                st = os.fstat(stream.fileno())
                need(st.st_uid==task and st.st_nlink==1 and st.st_size<=OUTPUT-total,'ARTIFACT_LIMIT')
                at,h = 0,hashlib.sha256()
                while chunk := stream.read(CHUNK):
                    need(at+len(chunk)<=st.st_size,'ARTIFACT_SIZE')
                    db.execute('INSERT INTO artifacts VALUES(?,?,?,?,?)',(job.name,name,at,chunk,sha(chunk)))
                    h.update(chunk)
                    at += len(chunk)
                need(at==st.st_size,'ARTIFACT_CHANGED')
                total += at
                meta = dict(path=name,size=at,sha256=h.hexdigest())
                files.append(dict(**meta,external=True))
                manifest.append(dict(**meta,status='VERIFIED'))
    return files,manifest

def next_residue(db, store, cursor):
    # At most one sealed temporary upload per idle poll. Resume after a bad row.
    item = db.execute("""SELECT id,scope FROM uploads WHERE id>? AND sealed=1
        AND json_extract(CAST(writer AS TEXT),'$.temporaryVersion')=2 ORDER BY id LIMIT 1""",
        (cursor,)).fetchone()
    if not item:
        return '', None
    key, raw = item
    link = json.loads(raw)['binding']
    need(key==link['uploadId'] and valid(link['jobId']), 'PROJECT_BINDING')
    return key, store.attempt_for(link['jobId'])

def reclaim_attempt(db, store, attempt):
    if not attempt or store.unresolved():
        return False
    row = store.record(attempt)
    if not row.get('receipt',{}).get('success') or 'ack' not in row:
        return False
    binding = row['intent']['binding']
    need(binding['attemptId']==attempt, 'RETAIN')
    return reclaim_copies(db, binding, row, temporary_only=True)

def reclaim_copies(db, binding, row, *, temporary_only=False):
    """Inside an IMMEDIATE transaction, only for a committed normal receipt.
    Host ACK proves the controller already holds the verified output. No ledger writes.
    """
    a = binding['attemptId']
    evidence, ack, receipt = row['result'], row['ack'], row['receipt']
    result = evidence['body']
    need(valid(a) and 'fault' not in row and 'bootRetirement' not in row and
         evidence['zero'] is True and result['execution'] in ('SUCCEEDED','FAILED','CANCELLED','TIMED_OUT') and receipt['source']=='LINUX_CGROUP_V2' and
         all(receipt[k] is True for k in ('success','processesZero','workspaceRemoved','protectedRootVerified')) and
         all(encode(b)==encode(binding) for b in (row['intent']['binding'],result['targetBinding'],
             receipt['targetBinding'],ack['binding'],row['cleanup']['binding'])) and
         valid(ack['cleanupOpId']) and ack['cleanupOpId']==receipt['cleanupOpId']==row['cleanup']['cleanupOpId'] and
         digest(result)==evidence['resultDigest'] and
         all(evidence[k]==receipt[k]==ack[k]==row['cleanup'][k] for k in ('resultDigest','manifestDigest')),
         'RETAIN')
    uploads = db.execute("""SELECT id,scope,pos,writer FROM uploads WHERE sealed=1 AND
        json_extract(CAST(scope AS TEXT),'$.binding.jobId')=?""",(binding['jobId'],)).fetchall()
    if not uploads:
        return False  # no project payload (e.g. D1)
    need(len(uploads)==1,'AMBIGUOUS_UPLOAD')
    key, raw, size, writer = uploads[0]
    if temporary_only and json.loads(writer).get('temporaryVersion') != 2:
        return False
    anchor = json.loads(raw)
    project = anchor['project']
    need(valid(key) and size==project['size'] and anchor['binding']==dict(jobId=binding['jobId'],
         uploadId=key,requestDigest=binding['requestDigest'],projectDigest=project['sha256']) and
         all(encode(json.loads(writer)[k])==encode(binding[k]) for k in
             ('vmId','nodeId','controllerEpoch','controllerInstanceId','bootId')), 'RETAIN')
    verify(db,key,project)
    files = result['files']
    manifest = [dict(path=f['path'],status='MISSING') if f.get('missing') is True else
                dict(path=f['path'],size=f['size'],sha256=f['sha256'],status='VERIFIED') for f in files]
    need(len({f['path'] for f in files})==len(files) and
         all((f.get('missing') is True and set(f)=={'path','missing'}) or
             (f.get('external') is True and 'missing' not in f) for f in files),'RETAIN')
    files = [f for f in files if not f.get('missing')]
    need(digest(manifest)==ack['manifestDigest'] and
         {x[0] for x in db.execute('SELECT DISTINCT path FROM artifacts WHERE attempt=?',(a,))}==
         {f['path'] for f in files if f['size']},'RETAIN')
    for f in files:
        h, at = hashlib.sha256(), 0
        for pos,data,checksum in db.execute('SELECT pos,data,sum FROM artifacts WHERE attempt=? AND path=? ORDER BY pos',
                                            (a,f['path'])):
            need(pos==at and sha(data)==checksum,'RETAIN')
            h.update(data)
            at += len(data)
        need(at==f['size'] and h.hexdigest()==f['sha256'],'RETAIN')
    db.execute('DELETE FROM artifacts WHERE attempt=?',(a,))
    db.execute('DELETE FROM chunks WHERE id=?',(key,))
    db.execute('DELETE FROM uploads WHERE id=?',(key,))
    return True

def download(p,s,current):
    shape(p,['binding','action','name','offset','development'])
    b = p['binding']
    shape(b,KEYS)
    a = b['attemptId']
    need(valid(a) and current['bootId']==b['bootId'] and s.unresolved()==a,'OUTPUT_SCOPE')
    row = s.record(a)
    need(row and encode(row['intent']['binding'])==encode(b) and row['intent']['leaseUntil']>now()
         and 'result' in row and row['result']['zero'] and 'cleanup' not in row,'RESULT_REQUIRED')
    at,name = p['offset'],p['name']
    f = next((x for x in row['result']['body']['files'] if x['path']==name and x.get('external')),None)
    need(f and type(at) is int and 0<=at<f['size'] and at%CHUNK==0,'OUTPUT_RANGE')
    with opened() as db:
        chunks=[]
        for pos in range(at,min(at+(8 if at else 1)*CHUNK,f['size']),CHUNK):
            part = db.execute('SELECT data,sum FROM artifacts WHERE attempt=? AND path=? AND pos=?',(a,name,pos)).fetchone()
            need(part and len(part[0])==min(CHUNK,f['size']-pos) and sha(part[0])==part[1],'OUTPUT_CORRUPT')
            chunks.append(part[0])
        raw=b''.join(chunks)
        fmt={}
        if len(chunks)>1:
            wire=zlib.compress(raw,level=1,wbits=-15)
            if len(wire)<=CHUNK:
                fmt['codec']='deflate'
            else:
                raw=wire=chunks[0]
        else:
            wire=raw
        return dict(sha256=f['sha256'],block=dict(offset=at,index=at//CHUNK,length=len(raw),
                    sha256=sha(raw),data=base64.b64encode(wire).decode(),**fmt))
