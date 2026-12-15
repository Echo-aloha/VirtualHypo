# VirtualHypo V3.0.4 — Security, Reliability and Owner Control Update

[简体中文](README.zh-CN.md) · [Prerequisites](PREREQUISITES.md) · [Deployment guide](AI_DEPLOYMENT.md) · [Release notes](RELEASE_NOTES.md)

VirtualHypo provides virtualized development and software testing infrastructure for AI agents. An agent submits a small offline project through a local CLI or Model Context Protocol (MCP) client. A platform controller manages an isolated Hyper-V workspace, controls file exchange, returns requested artifacts and records cleanup. The client verifies artifacts before acknowledging delivery. Trusted recovery checks protect the transition to a new session.

**V3.0.4 is a public source maintenance release for offline personal development.** It includes the owner controls and four fixes introduced after V3.0.2, plus the Linux idle power state fix. Project-owned code and documentation use [Apache-2.0](LICENSE).

The [PowerShell 7 and WPF panel](owner/README.md) lets the owner set a shared development area, exclude sensitive resources and stop new work across both platforms. After a Linux Controller restart, a verified power-off observation now survives an idle exit even if there is no session to retire. The owner can re-enable on-demand use once cleanup and shutdown are confirmed.

[Release notes](RELEASE_NOTES.md) · [Linux maintenance](docs/maintenance/V304-SUMMARY.md) · [Owner control and earlier fixes](docs/maintenance/V303-SUMMARY.md) · [Remaining limits](docs/maintenance/BACKLOG.md) · [DEP-01](docs/maintenance/DEP-01-SUMMARY.md)

Before enabling, confirm the owner-approved area and exclusions. Use minimum necessary inputs. Turning the switch off cancels work and can discard undelivered artifacts. See [input restrictions](SECURITY.md#project-input-boundary-l-01).

## Before you deploy

The deployment model is **AI-Assisted Deployment**. Operators supply the [required host, guest media and tools](PREREQUISITES.md) and use a local engineering agent such as Codex for the [read-only assessment](AI_DEPLOYMENT.md). On a new site, stop at the documented trust boundary. Never fabricate predecessor records, bypass checks or weaken security settings to make an installation succeed.

Independent first-site trust enrollment remains outside the verified scope. See [deployment limits](docs/GAPS.md).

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
