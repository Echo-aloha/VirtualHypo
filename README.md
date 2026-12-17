# VirtualHypo V3.0.7 — Direct Submission and Node Handoff

[简体中文](README.zh-CN.md) · [Prerequisites](PREREQUISITES.md) · [Deployment guide](AI_DEPLOYMENT.md) · [Release notes](RELEASE_NOTES.md)

VirtualHypo provides virtualized development and software testing infrastructure for personal offline AI-agent workflows. Instead of running agent-generated code directly on the host, in WSL, or in a shared container, an agent submits a bounded offline project through a local CLI or Model Context Protocol (MCP) server. A dedicated platform controller executes the job inside an isolated, network-free Hyper-V guest, controls file exchange, collects declared artifacts, verifies cleanup, and enforces trusted recovery before a new session can start.

**V3.0.7 is a public source release for personal offline development.** Production dispatch remains disabled. Project-owned code and documentation are licensed under [Apache-2.0](LICENSE).

## Architecture and Capabilities

- **Windows host and Hyper-V environment**: Requires a Windows host with Hyper-V, PowerShell 7, Node.js, .NET/Framework build tools, and operator-supplied Windows and Ubuntu guest media. See [Prerequisites](PREREQUISITES.md).
- **Dual isolated nodes (Linux & Windows)**: Linux (`Perf2`) and Windows (`WR`) run as independent platform controllers with separate native R1 bridges, service identities, admission ledgers, and recovery records. No shared broker sits between them. Prefer Linux for general offline tasks (Python, Node.js, Bash, C, C++, Make); use Windows for Windows-specific workloads (Python, Node.js, .NET, C, C++, CMD, and policy-dependent PowerShell).
- **MCP integration and four-harness control panels**: Three MCP roles and four desktop harnesses share one workflow. Each harness manages Linux and Windows local access in a single panel: Antigravity uses a side panel, DeepSeek Harness a Cordis page, OpenCode Desktop a GUI panel, and Codex Desktop an inline MCP Apps card. See [panel build inputs](verification/harness-panel/README.md).
- **Owner master control vs. harness local permissions**: The elevated [PowerShell 7 + WPF owner panel](owner/README.md) defines the global switch, shared development workspace root, and relative exclusions. Global off and global exclusions always take precedence. Each harness panel only controls its own local Linux/Windows switches and optional subdirectory allowlist within the owner-approved area (clearing the final allowlist entry requires explicit confirmation). Ordinary sessions cannot elevate privileges, widen scope, or bypass owner controls. Turning the global switch off cancels active work and may expire undelivered artifacts; a local harness pause preserves in-flight jobs.
- **Direct submission, wake, cleanup, and delivery**: Both platforms accept direct cold-state submissions (`submit_review`), with Windows preparing its session on demand. Clients collect results by original job ID with bounded waiting (`get_review_result`, `waitMs` 0–60000 ms, default 0, 30000 recommended), verify SHA-256 artifact digests and cleanup receipts before acknowledging delivery (`RELEASED`), and never auto-resubmit on timeout or uncertain admission. Pure status queries do not wake nodes or renew business idle timers.
- **Dual-node coordination (`Gate.exe`) and serial fallback**: An unelevated, on-demand [Gate](common/handoff/Gate.cs) uses a short-lived exclusive file lock and per-platform records to enforce strict cross-platform business serialization. After verified cleanup and delivery, the next platform can be submitted directly; if host resources permit, both nodes may remain powered while only one executes business work. When capacity is insufficient, coordination falls back to full serialization. The 90-second natural idle retirement policy, runtime disk identity checks, and trusted recovery boundaries remain intact.
- **VH self-maintenance isolation**: Development, debugging, regression, and repair of VirtualHypo itself must run in an independent host environment and must never be submitted to VH-Linux or VH-Windows. Ordinary projects must not fall back to host execution when isolation is restricted.

## How a Job Travels

| Stage | Responsibility |
| --- | --- |
| [Client · Perf1](client/README.md) | Validate workspace root, sensitive ancestors, exclusions, links/reparse points and file identity; submit once with a unique `idempotencyKey`; collect and verify by `jobId`. |
| [Platform controllers](common/README.md) | Keep separate native R1 bridges, service identities, admission ledgers, and recovery state, coordinated only through the minimal on-demand Gate. |
| [Windows · WR](windows/README.md) | Verify release inputs, use the Windows Harness DPAPI credential and guest services, track protected work storage, archive evidence, and verify handoff before admission. |
| [Linux · Perf2](linux/README.md) | Use a dedicated channel, two distinct adapter layouts, authenticated registration, guest ledger checks, and constrained offline tasks. |
| Return | Verify `CLOSED`, terminal verdict, exit code, `cleanupSucceeded=true`, cleanup receipt, artifact SHA-256 digests, and `delivery.state=RELEASED`. |

## Source Build, Assembly, and Deployability Boundaries

The deployment model is **AI-Assisted Deployment**, not a one-click or out-of-the-box installer. This repository is a sanitized source distribution containing role registries, `.in` binding templates, offline assembly tools, owner panel sources, `Gate.cs`, and panel build sources. It includes **no** OS images, prebuilt binaries, npm packages, credentials, or populated control/site records.

1. Follow [Prerequisites](PREREQUISITES.md), [AI-Assisted Deployment](AI_DEPLOYMENT.md), [Scenario Profiles](assembly/README.md), [Binding Rules](docs/BINDINGS.md), and [Build Inputs](DEPENDENCIES.md) in a disposable offline build environment.
2. Independent first-site trust enrollment, automated fresh-machine initialization, and standalone third-party deployment remain **unverified** (planned for V3.1.0). On a blank site, stop at the documented trust boundary in [docs/GAPS.md](docs/GAPS.md). Never fabricate predecessor records, bypass checks, or weaken security controls.

## Verified Scope and Limitations (V3.0.7)

At the maintainer's existing personal offline development site (owner-accepted):

- Four clients (**Antigravity**, **DeepSeek Harness**, **OpenCode Desktop**, **Codex Desktop**) completed dual-platform invocations; **8/8** normal business jobs passed with exit code 0, confirmed cleanup, verified artifact SHA-256 digests, and `RELEASED` delivery.
- Direct Windows cold-state submission succeeded **4/4**; two-call short-task flows reached **8/8**; bidirectional platform handoffs succeeded **4/4**; zero duplicate admissions and zero cross-platform parallel business runs were observed.

Explicit verification boundaries (see [V3.0.7 maintenance summary](docs/maintenance/V307-SUMMARY.md) and [backlog](docs/maintenance/BACKLOG.md)):

- Simultaneous two-VM uptime was not naturally observed during acceptance (runs followed the capacity-insufficient serial fallback).
- Live dual-node stress tests and fault-injection paths were not executed on the live environment.
- OpenCode's final `waitMs` argument was not independently expanded; no complete comparable token-savings baseline exists; timing depends on host resources, execution order, and client thinking/wait time.
- Synthetic offline tests are separate from live acceptance and do not substitute for live qualification.

## Trust, Security, and Licensing

Treat all guest outputs and artifacts as untrusted data. VirtualHypo is an engineering source distribution for personal offline development — **not** a production-certified security product. VM escape, host compromise, and implementation defects remain possible. Keep secrets and production workloads out of this environment.

[V3.0.7 maintenance](docs/maintenance/V307-SUMMARY.md) · [Operational limits](docs/maintenance/BACKLOG.md) · [Deployment limits](docs/GAPS.md) · [Acceptance checklist](docs/ACCEPTANCE.md) · [DEP-01](docs/maintenance/DEP-01-SUMMARY.md) · [Version manifest](VERSION_MANIFEST.json) · [Source provenance](SOURCE_PROVENANCE.md) · [Maintenance governance](SOURCE_GOVERNANCE.md) · [Security](SECURITY.md) · [Licensing](LICENSING.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
