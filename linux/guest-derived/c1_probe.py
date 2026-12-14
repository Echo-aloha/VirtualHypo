"""Phase 01-C only. A single authenticated, read-only message per AF_VSOCK connection."""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import platform
import shutil
import signal
import socket
import struct
import sys
import time
import uuid

SERVICE = "0000c351-facb-11e6-bd58-64006a7986d3"
PORT = 0xC351
LIMIT = 16384
OPS = ("hello", "health", "identity", "networkStatus", "ping")
ROOT = Path("/etc/virtualhypo-c1")
BIND = {"vmId", "deploymentId", "nodeId", "controllerInstanceId", "controllerEpoch",
        "configGeneration", "serviceId"}
GUEST = {"bootId", "agentInstanceId"}
FIELDS = {"major", "minor", "op", "requestId", "deadlineUtc", "binding", "payload"}


def require(ok, code):
    if not ok:
        raise ValueError(code)


def unique(pairs):
    result = {}
    for k, v in pairs:
        require(k not in result, "DUPLICATE")
        result[k] = v
    return result


def decode(data, limit=LIMIT):
    require(0 < len(data) <= limit, "FRAME_LIMIT")
    result = json.loads(data.decode("utf-8"), object_pairs_hook=unique,
                        parse_constant=lambda _: require(False, "NUMBER"))
    require(type(result) is dict, "OBJECT")
    return result


def pack(key, value, side, limit=LIMIT):
    raw = json.dumps(value, allow_nan=False, separators=(",", ":")).encode()
    body = base64.b64encode(raw).decode()
    mac = hmac.digest(key, f"VH3-C1/{side}/{body}".encode(), hashlib.sha256).hex().upper()
    msg = json.dumps(dict(body=body, mac=mac), separators=(",", ":")).encode()
    require(0 < len(msg) <= limit, "FRAME_LIMIT")
    return struct.pack(">I", len(msg)) + msg


def unpack(key, data, limit=LIMIT):
    obj = decode(data, limit)
    require(obj.keys() == {"body", "mac"} and all(type(x) is str for x in obj.values()), "ENVELOPE")
    body = obj["body"]
    expected = hmac.digest(key, f"VH3-C1/host/{body}".encode("ascii"), "sha256").hex().upper()
    require(hmac.compare_digest(obj["mac"], expected), "AUTH")
    raw = base64.b64decode(body, validate=True)
    require(base64.b64encode(raw).decode() == body, "BASE64")
    return decode(raw, limit)


def valid_uuid(s):
    return type(s) is str and str(uuid.UUID(s)) == s and uuid.UUID(s).int != 0


def validate_binding(pin):
    require(pin.keys() == BIND and pin["serviceId"] == SERVICE, "BINDING")
    for k in ("vmId", "deploymentId", "nodeId", "controllerInstanceId"):
        require(valid_uuid(pin[k]), "INVALID_ID")
    for k in ("configGeneration", "controllerEpoch"):
        require(type(pin[k]) is int and 0 < pin[k] < 2**53, "INVALID_GENERATION")


def network():
    # Zero guest NICs is the admitted topology. Only kernel loopback routes are allowed.
    links = {name for _, name in socket.if_nameindex()}
    v4 = Path("/proc/net/route").read_text().splitlines()[1:]
    v6 = Path("/proc/net/ipv6_route").read_text().splitlines()
    outside = sum(1 for row in v4 if row.split()[0] != "lo")
    outside += sum(1 for row in v6 if row.split()[-1] != "lo")
    return dict(offline=links == {"lo"} and not outside, nonLoopback=len(links - {"lo"}),
                externalRoutes=outside, loopback="lo" in links)


def response(req, pin, guest, seen, now):
    require(req.keys() == FIELDS and req["payload"] == {}, "FIELDS")
    require(type(req["major"]) is int and type(req["minor"]) is int and
            (req["major"], req["minor"]) == (3, 0), "PROTOCOL")
    require(req["op"] in OPS and valid_uuid(req["requestId"]), "OP_OR_ID")
    require(type(req["deadlineUtc"]) is int and now < req["deadlineUtc"] <= now + 10000, "DEADLINE")
    binding = req["binding"]
    full = {**pin, **guest}
    expected = pin if req["op"] == "hello" else full
    require(type(binding) is dict and binding == expected and
            all(type(binding[k]) is type(v) for k, v in expected.items()), "BINDING")
    for k, expiry in list(seen.items()):
        if expiry <= now:
            del seen[k]
    require(req["requestId"] not in seen and len(seen) < 512, "REPLAY_OR_BUSY")
    seen[req["requestId"]] = req["deadlineUtc"]
    info = network()
    return {**req, "binding": full, "payload": dict(
        os=sys.platform, distro=platform.freedesktop_os_release()["ID"],
        release=platform.freedesktop_os_release()["VERSION_ID"], uid=os.geteuid(), gid=os.getegid(),
        pid=os.getpid(), network=info, dispatchable=False, port=PORT,
        machineDigest=hashlib.sha256(Path("/etc/machine-id").read_text().strip().encode()).hexdigest(),
        architecture=platform.machine(), python=platform.python_version(),
        tools={name: bool(shutil.which(name)) for name in
               ("node", "bash", "gcc", "g++", "clang", "cmake", "dotnet", "javac",
                "chromium", "google-chrome", "git")})}


def remaining(end):
    seconds = end - time.monotonic()
    if seconds <= 0:
        raise TimeoutError("DEADLINE")
    return seconds


def read_exact(conn, n, end, limit=LIMIT):
    require(0 < n <= limit, "FRAME_LIMIT")
    buf = bytearray()
    while len(buf) < n:
        conn.settimeout(remaining(end))
        chunk = conn.recv(n - len(buf))
        require(chunk, "SHORT_FRAME")
        buf.extend(chunk)
    return bytes(buf)


def handle(conn, peer, key, pin, guest, seen):
    require(peer[0] == socket.VMADDR_CID_HOST and conn.getsockname()[1] == PORT, "ENDPOINT")
    end = time.monotonic() + 10
    size, = struct.unpack(">I", read_exact(conn, 4, end - 8))
    raw = read_exact(conn, size, end)
    conn.setblocking(False)
    try:
        # Hyper-V's Linux transport rejects MSG_PEEK. Any extra byte is fatal.
        require(not conn.recv(1), "TRAILING_DATA")
    except BlockingIOError:
        pass
    req = unpack(key, raw)
    now = time.time_ns() // 1_000_000
    reply = response(req, pin, guest, seen, now)
    end = min(end, time.monotonic() + (req["deadlineUtc"] - time.time_ns() // 1_000_000) / 1000)
    packet = pack(key, reply, "guest")
    conn.settimeout(remaining(end))
    conn.sendall(packet)
    print("OK", req["op"], req["requestId"], peer[0], PORT, flush=True)


def main():
    require(os.geteuid() != 0 and len(sys.argv) == 1, "IDENTITY")
    pin = decode((ROOT / "binding.json").read_bytes())
    validate_binding(pin)
    key = (Path(os.environ["CREDENTIALS_DIRECTORY"]) / "channel").read_bytes()
    require(len(key) == 32, "KEY")
    guest = dict(bootId=Path("/proc/sys/kernel/random/boot_id").read_text().strip(),
                 agentInstanceId=str(uuid.uuid4()))
    require(valid_uuid(guest["bootId"]), "BOOT")
    seen = {}
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    with socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM, 0) as server:
        server.bind((socket.VMADDR_CID_ANY, PORT))
        server.listen(4)
        # One local V06 interruption only. No remote control op or recurring fault.
        marker = Path(os.environ["STATE_DIRECTORY"]) / "v06-started"
        try:
            with marker.open("xb") as f:
                f.write(guest["bootId"].encode())
                f.flush()
                os.fsync(f.fileno())
        except FileExistsError:
            pass
        else:
            signal.signal(signal.SIGALRM, lambda *_: sys.exit(75))
            signal.alarm(55)
        print("READY", SERVICE, guest["bootId"], guest["agentInstanceId"], flush=True)
        while True:
            conn, peer = server.accept()
            with conn:
                try:
                    handle(conn, peer, key, pin, guest, seen)
                except (ValueError, OSError, KeyError, IndexError, TypeError, RecursionError) as ex:
                    # No reflection of unauthenticated strings, exceptions, or identity material.
                    code = str(ex) if type(ex) is ValueError and str(ex) in {
                        "AUTH", "ENDPOINT", "PROTOCOL", "BINDING", "REPLAY_OR_BUSY",
                        "OP_OR_ID", "DEADLINE", "FRAME_LIMIT", "TRAILING_DATA"} else type(ex).__name__
                    print("REFUSED", code, getattr(ex, "errno", None), flush=True)


if __name__ == "__main__":
    main()
