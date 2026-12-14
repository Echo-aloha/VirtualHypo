import ctypes
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
from ctypes import wintypes


MiB = 1024 * 1024
query = ctypes.WinDLL("kernel32", use_last_error=True).QueryInformationJobObject
query.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD, wintypes.LPDWORD]
query.restype = wintypes.BOOL


def job_info(code, count):
    result = (wintypes.DWORD * count)()
    if not query(None, code, result, ctypes.sizeof(result), None):
        raise ctypes.WinError(ctypes.get_last_error())
    return result


def cpu_worker(deadline, output):
    start = time.process_time()
    while time.time() < deadline:
        sum(range(30_000))
    Path(output).write_text(str(time.process_time() - start), encoding="ascii")


def cpu_limit():
    flags, rate = job_info(15, 2)
    deadline = time.time() + 6
    files = [Path(f"cpu-{index}.txt") for index in range(4)]
    workers = [subprocess.Popen([sys.executable, __file__, "--cpu", str(deadline), str(file)])
               for file in files]
    try:
        for worker in workers:
            if worker.wait(timeout=12):
                raise RuntimeError("CPU worker failed")
    finally:
        for worker in workers:
            if worker.poll() is None:
                worker.kill()
            worker.wait()
    seconds = sum(float(file.read_text(encoding="ascii")) for file in files)
    return {"flags": flags, "rate": rate, "seconds": seconds,
            "passed": bool(flags & 5 == 5 and rate == 2500 and 1 < seconds < 9)}


def memory_limit():
    blocks = []
    try:
        for _ in range(33):
            block = bytearray(16 * MiB)
            block[::4096] = bytes(len(block) // 4096)
            blocks.append(block)
    except MemoryError:
        return {"committedMiB": len(blocks) * 16, "refused": True, "passed": 192 <= len(blocks) * 16 <= 512}
    return {"committedMiB": len(blocks) * 16, "refused": False, "passed": False}


def process_limit():
    children = []
    rejected = 0
    try:
        for _ in range(50):
            try:
                children.append(subprocess.Popen([str(Path(os.environ["SystemRoot"]) / "System32" / "cmd.exe"), "/D", "/C", "PAUSE"],
                                                 stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
            except OSError:
                rejected += 1
        active = sum(child.poll() is None for child in children)
        return {"startedActiveChildren": active, "startupRejections": rejected,
                "passed": active == 47 and (rejected > 0 or len(children) > active)}
    finally:
        for child in children:
            if child.poll() is None:
                child.kill()
            child.wait()


def workspace_limit():
    file = Path("workspace-filler.bin")
    before = shutil.disk_usage(".")
    error = None
    written = 0
    try:
        with file.open("wb", buffering=0) as stream:
            block = bytes(4 * MiB)
            for _ in range(37):
                size = stream.write(block)
                written += size
                if size != len(block):
                    break
            stream.flush()
            os.fsync(stream.fileno())
    except OSError as exc:
        error = {"errno": exc.errno, "winerror": exc.winerror}
    finally:
        file.unlink(missing_ok=True)
    return {"volumeBytes": before.total, "writtenBytes": written, "error": error,
            "passed": before.total <= 128 * MiB and written < 128 * MiB and error is not None}


if len(sys.argv) > 1 and sys.argv[1] == "--cpu":
    cpu_worker(float(sys.argv[2]), sys.argv[3])
else:
    result = {name: probe() for name, probe in [("cpu", cpu_limit), ("memory", memory_limit),
                                               ("processCount", process_limit), ("workspace", workspace_limit)]}
    Path("resource-proof.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result))
    sys.exit(not all(value["passed"] for value in result.values()))
