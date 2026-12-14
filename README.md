# VirtualHypo V3.0.2 — Security Maintenance and Development Governance Update

[简体中文](README.zh-CN.md) · [Prerequisites](PREREQUISITES.md) · [Deployment guide](AI_DEPLOYMENT.md) · [Release notes](RELEASE_NOTES.md)

VirtualHypo provides virtualized development and software testing infrastructure for AI agents. An agent submits a small offline project through a local CLI or Model Context Protocol (MCP) client. A platform controller manages an isolated Hyper-V workspace, controls file exchange, returns requested artifacts and records cleanup. The client verifies artifacts before acknowledging delivery. Trusted recovery checks protect the transition to a new session.

**V3.0.2 is a public source maintenance release.** V3.0.1 was the first open source release. Project-owned code and documentation use [Apache-2.0](LICENSE).

At one existing site, DEP-01 upgraded cross-spawn from 7.0.6 to 7.1.2 on Windows, Linux and Client. V3.0.1 already included the corrected locks. This release documents five successful offline projects, recovery after a manual shutdown and the [development and maintenance policy](SOURCE_GOVERNANCE.md). Its scope is limited to the [three advisories](SECURITY.md#dependency-advisories) and those checks. Other sites need their own validation.

[Maintenance summary](docs/maintenance/DEP-01-SUMMARY.md) · [Retrospective](docs/maintenance/DEP-01-RETROSPECTIVE.md) · [Open items](docs/maintenance/BACKLOG.md)

**Project capture still requires a trusted workspace boundary.** L-01 remains open. The caller must restrict the project root and its ancestors independently. Without this protection, do not allow unattended capture. See [the input restrictions](SECURITY.md#project-input-boundary-l-01).

## Before you deploy

The deployment model is **AI-Assisted Deployment**. Operators supply the [required host, guest media and tools](PREREQUISITES.md) and use a local engineering agent such as Codex for the [read-only assessment](AI_DEPLOYMENT.md). On a new site, stop at the documented trust boundary. Never fabricate predecessor records, bypass checks or weaken security settings to make an installation succeed.

V3.0.2 has no fully verified path to establish trust on a blank host. Independent first-site enrollment and AI-assisted deployment support are planned for **V3.1.0**. No release date has been set. See [deployment limits](docs/GAPS.md).

## How a job travels

| Stage | Responsibility |
| --- | --- |
| [Client · Perf1](client/README.md) | Check the source directory, restrict file selection, submit once with a unique key and collect by job ID. |
| [Platform controllers](common/README.md) | Keep separate native R1 bridges, service identities, admission state and recovery records. No shared broker. |
| [Windows · WR](windows/README.md) | Verify release inputs, use the Windows Harness and guest services, track protected work storage, archive evidence and check handoff before successor admission. |
| [Linux · Perf2](linux/README.md) | Use a dedicated channel, two distinct adapter layouts, authenticated registration, guest ledger checks and constrained offline tasks. |
| Return | Check terminal outcome, receipt, hashes and release status. A timeout while watching does not settle a job. |

After authorized enrollment, start with a harmless project containing one file and one expected output. See the [MCP example and acceptance checklist](docs/ACCEPTANCE.md). Python, Node.js and native builds are supported by the corresponding tool policies. Windows also has .NET, CMD and policy-dependent PowerShell. Linux exposes Bash and Make.

## Trust and support

Treat guest files and text as untrusted. The host, hypervisor, protected service installation, independent approvals and trusted measurement process are part of the security boundary. Offline operation and constrained exchange reduce exposure. VM escape, host compromise and implementation defects remain possible. Keep secrets and production workloads out of this environment.

The [version manifest](VERSION_MANIFEST.json) lists validation limits. There is no independent clean build, third-party installation or full recovery qualification. This is an engineering source distribution for operators with a local AI agent. It includes no OS image, runtime or credentials.

Use focused branches for fixes. Record the source, build inputs, artifact hashes, deployment approval and acceptance together. Publish fixes as new versions. See [maintenance](SOURCE_GOVERNANCE.md), [security review](SECURITY.md) and [licensing](LICENSING.md). Project-owned code and documentation are licensed under [Apache-2.0](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md).
