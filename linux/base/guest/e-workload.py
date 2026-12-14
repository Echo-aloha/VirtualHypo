"""Only copied as task input. Never run by the host."""
import os
from pathlib import Path
import sys
import time

marker, case = sys.argv[1:]
assert os.getuid() == os.getgid() == 38102 and case in "123456"
print(marker, case, os.getpid(), os.getuid(), os.getgid(), flush=True)
print("stderr-"+marker, file=sys.stderr, flush=True)
Path("proof.txt").write_bytes((marker+"-"+case).encode("ascii"))
time.sleep({"2": 4, "3": 35, "4": 5, "5": 9}.get(case, 1))
