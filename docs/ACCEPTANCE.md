# Acceptance and ordinary operation

This checklist applies after operator-authorized enrollment in an isolated lab. A status request may wake a VM. Do not run these steps during a read-only assessment.

## Closed-state checks

Confirm platform identity, signed artifacts, isolated networking, separate R1 peers, clean target, ledger and previous settlement. Verify that wrong-role input, a missing required module, duplicate name, changed digest, unresolved binding and out-of-root path are rejected. Use disposable fixtures and confirm no ordinary task is consumed, no live ACL changes occur and no secret is read on failed client verification.

Confirm the protected owner policy and use synthetic inputs to verify sensitive roots, excluded ancestors and out-of-area rejection before upload. Confirm master OFF interrupts work and denies reconnects. Verify cleanup and retirement before re-enabling. See [scope](maintenance/BACKLOG.md).

## Minimal positive case

Use the [Client route](../client/README.md). In an empty lab project put one file named `main.py` with the following content.

```python
import os
from pathlib import Path

destination = Path(os.environ["VH_OUT"]) if os.name == "posix" else Path(".")
(destination / "proof.txt").write_bytes(b"vh-ok\n")
```

Use the scoped `review_environment_status` for the approved platform. For Windows, use the normal `windows_harness_session` prepare action only if authorized and needed. Pass the following shape to `submit_review` after inserting a real absolute project directory and a new unique key. For Windows change the platform and use a fresh key. Do not submit the placeholders.

```json
{
  "platform": "linux",
  "source": "<absolute private project directory>",
  "project": true,
  "include": ["main.py"],
  "entrypoint": "main.py",
  "language": "python",
  "resourceProfile": "dev",
  "timeoutSeconds": 30,
  "artifacts": ["proof.txt"],
  "idempotencyKey": "<new unique key>"
}
```

Save the key, jobId and uploadId privately. Poll `get_review_result` using the same platform, id and original absolute projectDirectory. Use bounded intervals. Allow the client to verify and acknowledge under .vh. Never acknowledge an unverified artifact. Require CLOSED, PASSED, exitCode 0, CONFIRMED cleanup, cleanupSucceeded true, a valid receipt, exact output bytes and matching SHA-256, and RELEASED delivery. For Windows verify taskContentsCleared, processesZero and protectedRootVerified separately.

The project bounds are 512 files, 8 MiB of input, eight artifacts and 4 MiB of output. Use dev up to 120 seconds or build up to 300 seconds as appropriate. Linux uses dev for Python, Node and Bash and build for C, C++ and Make. Windows uses dev for CMD, Python, Node and policy-permitted PowerShell and build for .NET, C and C++. Use minimal includes, no production data and no network.

## Follow-up cases

Test expected build failure, a successful successor, multi-file transfer, recovery after an approved interruption, idle retirement and a new session. Verify no stale process, pending output, admission leak or unintended service registration. Record policy refusals as refusals. Treat UNKNOWN, incomplete delivery, missing cleanup or failed isolation as unresolved. Retain redacted evidence and stop. [Recovery rules](RECOVERY.md) apply before retries.
