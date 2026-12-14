import os
from pathlib import Path
import sys
import time

if os.geteuid() != 65534:
    raise RuntimeError("requires the VH guest task account")
print("task stdout", flush=True)
print("task stderr", file=sys.stderr, flush=True)
Path("proof.txt").write_text("guest proof\n", encoding="utf-8")
if sys.argv[1] == "wait":
    time.sleep(30)
sys.exit(int(sys.argv[1]))
