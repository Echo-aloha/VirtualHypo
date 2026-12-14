"""Real main through ready. No Linux devices, sockets, credentials, mounts or live disks."""
import errno, io, os, stat, sys, tempfile
from contextlib import redirect_stderr
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
assert root.is_relative_to(Path(tempfile.gettempdir()).resolve()) and __debug__
sys.path.insert(0, str(root/'guest'))
import dr_bridge as b

class StopAtDevice(Exception):
    pass

calls = []
def gate(name, fact):
    calls.append((name, fact))

def enter(reason=None):
    calls.clear()
    err = io.StringIO()
    with redirect_stderr(err):
        try:
            b.main()
        except StopAtDevice:
            assert reason is None and calls[0] == ('ready', 'a'*64)
            if b.t['role'] == 'bind':
                assert calls[1] == ('diagnostics','UNAVAILABLE')
        except (RuntimeError, OSError) as e:
            assert reason and not calls and 'step:KIT' in err.getvalue(), (reason, err.getvalue())
            assert 'path:/mnt/dr-kit' in err.getvalue() and reason in err.getvalue()
            if isinstance(e, OSError):
                assert e.errno == errno.EACCES and 'secret-test' not in err.getvalue()
        else:
            raise AssertionError('device boundary missed')

b.t = dict(role='capture', vmId=b.dr.VM, storeId=b.dr.SID, dbId=b.dr.DB, pins={'file':'a'*64})
b.key = bytes(32)
with tempfile.TemporaryDirectory(dir=root) as d:
    b.KIT = Path(d).resolve()/'dr-kit'
    meta = SimpleNamespace(st_mode=stat.S_IFDIR|0o700, st_uid=0, st_gid=0)
    real_lstat = Path.lstat
    def lstat(p):
        if p != b.KIT:
            return real_lstat(p)
        real_lstat(p)
        return meta
    with (patch.object(Path,'lstat',lstat), patch.object(b,'mounted',return_value=False) as mount,
          patch.object(b,'run',side_effect=lambda cmd,*a: 'microsoft' if cmd=='systemd-detect-virt' else '/dev/sda1'),
          patch.object(b.wire,'network',return_value={'offline':True}), patch.object(b.shutil,'which',return_value=True),
          patch.object(b,'gate',side_effect=gate), patch.object(b,'device',side_effect=StopAtDevice),
          patch.object(b,'cloud_evidence',return_value='UNAVAILABLE'), patch.object(b,'checksum',return_value='a'*64)):
        assert not b.KIT.exists()
        enter()
        assert b.KIT.is_dir()
        b.t['role']='bind'
        enter()
        print('PASS main capture -> residual empty directory -> bind ready + diagnostics')
        meta.st_mode=stat.S_IFLNK|0o700
        enter('KIT_PATH')
        meta.st_mode=stat.S_IFDIR|0o755
        enter('KIT_ACCESS')
        meta.st_mode=stat.S_IFDIR|0o700
        meta.st_uid=1
        enter('KIT_ACCESS')
        meta.st_uid=0
        mount.return_value=True
        enter('KIT_MOUNT')
        mount.return_value=False
        (b.KIT/'retain').write_text('unchanged')
        enter('KIT_CONTENT')
        assert (b.KIT/'retain').read_text()=='unchanged'
        print('PASS synthetic link, mode, owner, existing mount and real nonempty directory refused before ready')
        with patch.object(Path,'mkdir',side_effect=PermissionError(errno.EACCES,'secret-test')):
            enter('type:PermissionError errno:13')
        print('PASS original exception retained and pre-listen diagnostic redacted')
