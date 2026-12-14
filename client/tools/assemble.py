"""Offline source verification and byte-exact rendering for VH maintainers.

Only stage inert sources on a private, disposable, offline build machine.
The approval document is an independent, reviewed input. No service access.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys

FIELD = re.compile(rb"@@VH_[A-Z_]+_[0-9]+@@")
ROOT = Path(__file__).resolve().parent.parent

def require(condition, error):
    if not condition:
        raise ValueError(error)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def pairs(items):
    obj = dict(items)
    require(len(items) == len(obj), "duplicate JSON keys")
    return obj

def checked_file(p):
    require(p.is_absolute() and p.resolve(strict=True) == p, "redirected input")
    for a in (p, *p.parents):
        entry = a.lstat()
        require(not stat.S_ISLNK(entry.st_mode) and not getattr(entry, "st_file_attributes", 0) & 1024, "link")
    info = p.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size < 16777216, "unexpected input")
    return p.read_bytes()

def relative(s):
    require(re.fullmatch(r"[A-Za-z0-9_./-]+", s), "path")
    for part in s.split("/"):
        require(part and part not in (".","..") and not part.endswith(".") and
                part.split(".")[0].upper() not in {"CON","PRN","NUL","AUX",
                *("COM"+str(i) for i in range(10)), *("LPT"+str(i) for i in range(10))}, "unsafe path")
    return s

def load(path, pin):
    data = checked_file(path)
    require(sha(data) == pin.lower(), "untrusted input")
    return json.loads(data, object_pairs_hook=pairs)

def check(root, registry, plan=None):
    result = {}
    seen = set()
    if plan is not None:
        require(set(plan) == {"role","source","outputs"} and plan["role"] == registry["role"]
                and plan["source"] == registry["source"], "wrong role or source")
    for entry in registry["files"]:
        path = relative(entry["path"])
        stored = relative(entry["stored"])
        require(stored in (path, path+".in") and path.lower() not in seen, "duplicate or renamed")
        seen.add(path.lower())
        data = checked_file(root / stored)
        require(sha(data) == entry["digest"].lower(), "changed source")
        keys = [k.decode() for k in FIELD.findall(data)]
        require(keys == entry["tokens"] and len(keys) == len(set(keys)), "broken field list")
        if plan is not None:
            row = plan["outputs"][path]
            require(set(row) == {"values","sha256"} and set(row["values"]) == set(keys), "bad binding keys")
            def bind(match):
                val = row["values"][match[0].decode()]
                require(type(val) is str and 0 < len(val) <= 1024 and
                        not any(c in val for c in ["\x00","\r","\n","@@VH_"]), "bad literal")
                return val.encode("utf-8")
            data = FIELD.sub(bind, data)
            require(b"@@VH_" not in data and sha(data) == row["sha256"].lower(), "unapproved output")
        result[path] = data
    require(result and (plan is None or set(plan["outputs"]) == set(result)), "coverage")
    return result

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("registry_sha256")
    ap.add_argument("--approval", type=Path)
    ap.add_argument("--approval-sha256")
    ap.add_argument("--output", type=Path)
    args = ap.parse_args()
    registry = load(ROOT/"source.json", args.registry_sha256)
    if args.approval is None:
        require(args.output is None and args.approval_sha256 is None, "missing approval")
        print("Verified source records",len(check(ROOT,registry)))
        return
    require(args.output and args.approval_sha256 and args.approval.is_absolute(), "missing arguments")
    require(not args.approval.is_relative_to(ROOT), "keep approval outside source")
    plan = load(args.approval,args.approval_sha256)
    result = check(ROOT,registry,plan)
    out = args.output
    require(out.is_absolute() and out.parent.resolve(strict=True) == out.parent and
            not out.is_relative_to(ROOT) and out.name not in ("",".",".."), "bad destination")
    relative(out.name)
    for parent in out.parents:
        require(not getattr(parent.lstat(),"st_file_attributes",0) & 1024, "reparse point")
    out.mkdir(mode=0o700,exist_ok=False)
    for path,data in result.items():
        file = out / path
        file.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        with file.open("xb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        require(checked_file(file) == data, "readback")
    print("Source assembly verified",len(result),"files. No deployment or grant.")

if __name__ == "__main__":
    try:
        main()
    except (OSError, TypeError, ValueError, KeyError, AttributeError):
        sys.exit("Source verification failed. Quarantine any partial output.")
