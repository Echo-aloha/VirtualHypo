"""Fixed pre-exec gate. Already inside the task unit, with all runner limits applied."""
import json
import os
from pathlib import Path
import sys

job = Path.cwd()
p = json.loads((job/'launch.json').read_text())
env = {'HOME':str(job/'home'), 'TMPDIR':str(job/'tmp'), 'PATH':'/usr/bin:/bin',
       'LANG':'C.UTF-8', 'VH_OUT':str(job/'out'), 'VH_ENV':str(job/'env')}
# No external interpreters, systemd environment, token, credential or auxiliary fd.
os.closerange(3, 65536)
print(json.dumps({'pid':os.getpid(),'uid':os.getuid(),'gid':os.getgid(),
                  'invocation':os.environ['INVOCATION_ID'],'groups':os.getgroups(),'exe':sys.executable}),flush=True)
if os.read(0,1) != b'G':
    sys.exit(125)
os.dup2(os.open('/dev/null',os.O_RDONLY),0)
os.closerange(3, 65536)
if 'language' in p:
    # Already uid 38102. Only the gate writes the phase channel. Bound both
    # streams while continuing to drain output to prevent pipe deadlocks.
    import ctypes, selectors, subprocess, time, base64
    if ctypes.CDLL(None).prctl(4,0,0,0,0) != 0:  # PR_SET_DUMPABLE
        sys.exit(125)
    src, build = job/'src', job/'build'
    entry, lang = str(src/p['entrypoint']), p['language']
    flags = os.statvfs(build)
    if (not build.is_mount() or build.stat().st_uid!=38102 or
            bool(flags.f_flag&os.ST_NOEXEC)!=(p['resourceProfile']=='dev') or
            flags.f_blocks*flags.f_frsize!=(32 if p['resourceProfile']=='dev' else 96)*1024**2):
        sys.exit(125)
    env['PATH']='/opt/node/bin:/usr/bin:/bin'
    env.update(VH_SRC=str(src), VH_BUILD=str(build), TMPDIR=str(build))
    def report(**msg):
        print(json.dumps(msg,separators=(',',':')),flush=True)
    def stage(name,argv):
        start = time.monotonic()
        report(begin=name)
        total = [0,0]
        kept = [bytearray(),bytearray()]
        try:
            with subprocess.Popen(argv,env=env,cwd=build,stdin=subprocess.DEVNULL,
                                  stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                                  close_fds=True) as child, selectors.DefaultSelector() as sel:
                for i,s in enumerate((child.stdout,child.stderr)):
                    sel.register(s,selectors.EVENT_READ,i)
                while sel.get_map():
                    for key,_ in sel.select():
                        data = os.read(key.fd,16384)
                        if not data:
                            sel.unregister(key.fd)
                            continue
                        i = key.data
                        total[i] += len(data)
                        kept[i].extend(data[:1024-len(kept[i])])
                rc = child.wait()
                code = rc if rc>=0 else 128-rc
        except OSError:
            code = 126
        report(end=name,exitCode=code,elapsedMs=int((time.monotonic()-start)*1000),
               sizes=total,data=[base64.b64encode(x).decode() for x in kept])
        return code
    exe = str(build/'program')
    if lang in ('c','cpp','make'):
        if lang=='make':
            cmd = ['/opt/vh3-make-4.4.1/bin/make','-j1','-f',entry]
        else:
            cmd = (['/usr/bin/gcc','-std=c17'] if lang=='c' else ['/usr/bin/g++','-std=c++17'])
            cmd += [entry,'-o',exe]
        rc = stage('compile',cmd)
        if rc:
            sys.exit(rc)
        argv = [exe]
    elif lang=='python':
        argv = ['/usr/bin/python3','-I','-B','-c',
                'import os,sys,runpy; root=sys.argv.pop(1); sys.argv.pop(0); sys.path[:0]=[os.path.dirname(sys.argv[0]),root]; runpy.run_path(sys.argv[0],run_name="__main__")',
                str(src),entry]
    elif lang=='node':
        argv = ['/opt/node/bin/node',entry]
    elif lang=='bash':
        argv = ['/usr/bin/bash','--noprofile','--norc',entry]
    else:
        sys.exit(125)
    sys.exit(stage('run',argv+p['arguments']))

if p.get('version') == 2:
    wrapper = ('import os,runpy,sys; root=sys.argv.pop(1); sys.argv.pop(0); '
               'sys.path[:0]=[os.path.dirname(sys.argv[0]),root]; '
               'runpy.run_path(sys.argv[0],run_name="__main__")')
    os.execve('/usr/bin/python3',['/usr/bin/python3','-I','-B','-c',wrapper,
              str(job/'src'),str(job/'src'/p['entrypoint']),*p['arguments']],env)
os.execve('/usr/bin/python3',['/usr/bin/python3','-I','-B',str(job/'src'/p['entrypoint']),*p['arguments']],env)
