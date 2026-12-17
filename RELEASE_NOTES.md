# VirtualHypo V3.0.7 — Direct Submission and Node Handoff

2026-12-17 · Public source release · Personal offline development · Apache-2.0

This public release extends public V3.0.4 and incorporates the V3.0.5, V3.0.6, and V3.0.7 milestones. Production dispatch remains disabled. Independent first-site trust enrollment on a blank third-party host remains unverified (see [deployment limits](docs/GAPS.md)).

## What is new in V3.0.7

- **Direct cold-state submission and bounded observation**: Both platforms accept direct cold submissions (`submit_review`), with Windows preparing its session on demand. MCP initialization performs lightweight local configuration and permission checks without waking a VM. `get_review_result` supports optional `waitMs` from 0 to 60000 ms (0 default, 30000 recommended). Pure status queries no longer wake nodes or renew business idle timers. Cancellation or disconnection stops observation without cancelling the remote job; uncertain admissions resolve by original identity (`jobId`/`uploadId`) rather than auto-resubmitting.
- **On-demand Gate and cross-platform handoff**: An unelevated `Gate.exe` (`common/handoff/Gate.cs`) enforces exclusive cross-platform business admission through a short-lived exclusive file lock and per-platform records. After verified cleanup and delivery, the next platform can be submitted directly. If host resources permit, both nodes may remain powered while only one executes business work; insufficient capacity falls back to full serialization. The 90-second idle retirement policy, disk identity checks, and trusted recovery boundaries remain intact.
- **Hardening included in V3.0.7**: Covers capacity-wait accounting and WPF stop detection, bounded short-lock contention and conservative fencing, isolation of Windows coordination anomalies from runtime disk recovery, authorized Linux owner maintenance startup, historical archived upload accounting vs. live unsettled work, and individual Hyper-V VM ID queries.
- **Included milestones since public V3.0.4**:
  - **V3.0.5 (Unified Harness Panel)**: One local panel per harness (Antigravity side panel, DeepSeek Cordis page, OpenCode GUI panel, Codex inline MCP Apps card) controlling independent Linux/Windows access and subdirectory allowlists within global owner policy, with confirmation before clearing the final allowlist entry and isolated UI-only tools.
  - **V3.0.6 (Harness Guidance and Windows Recovery)**: Unified MCP server/tool instructions, Windows drive-letter case normalization preserving exact path checks, explicit-ACE protected DACL verification (accepting only the equivalent AutoInherited control bit), and the independent-host VH self-maintenance rule.

## Acceptance Summary and Boundaries

At the maintainer's existing personal offline development installation:

- **Passed**: All four desktop clients (Antigravity, DeepSeek Harness, OpenCode Desktop, Codex Desktop) completed dual-platform runs; **8/8** normal business jobs passed with exit code 0, confirmed cleanup, verified artifact SHA-256 digests, and `RELEASED` delivery; **4/4** Windows cold direct submissions; **8/8** two-call short-task flows; **4/4** bidirectional handoffs; zero duplicate admissions or cross-platform parallel business runs observed.
- **Not observed / unverified**: Simultaneous two-VM uptime was not naturally observed (capacity-insufficient serial fallback applied); live dual-node pressure and fault-injection paths were not executed on the live host; OpenCode's final `waitMs` was not independently expanded; no complete comparable token-savings baseline exists; timings depend on host resources, execution order, and client wait time.

See [V3.0.7 maintenance summary](docs/maintenance/V307-SUMMARY.md) and [remaining limits](docs/maintenance/BACKLOG.md).

## Historical Milestone Notes

### V3.0.6 — Harness Guidance and Windows Recovery (2026-12-16)

MCP initialization and six tool descriptions explain cold starts, submission and delivery. Windows accepts either drive-letter case while preserving exact path checks. Windows archive recovery validates the protected DACL and explicit entries, including the equivalent AutoInherited form. All eight jobs across four clients passed with confirmed cleanup and delivery; the owner accepted early Windows preparation observed in two clients. See [V3.0.6 summary](docs/maintenance/V306-SUMMARY.md).

### V3.0.5 — Unified Harness Panel (2026-12-15)

One local panel per harness controls both platforms within the global owner policy. The existing installation passed desktop and task lifecycle acceptance. The final Client change hides the elevated console when opening the owner panel. See [V3.0.5 summary](docs/maintenance/V305-SUMMARY.md) and [panel build instructions](verification/harness-panel/README.md).

### V3.0.4 — Security, Reliability and Owner Control Update (2026-12-15, Public Source Release)

Extended public V3.0.2 with the V3.0.3 owner panel, capture boundary (L-01), Windows read-only cleanup (M-02), transport fault-entry removal (L-02), MSVC selection (L-03), and the V3.0.4 Linux idle power-state OFF persistence fix. See [V3.0.4 summary](docs/maintenance/V304-SUMMARY.md) and [V3.0.3 summary](docs/maintenance/V303-SUMMARY.md).
