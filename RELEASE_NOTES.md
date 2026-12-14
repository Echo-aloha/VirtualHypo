# VirtualHypo V3.0.2 — Security Maintenance and Development Governance Update

**2026-12-14 · Public source maintenance release · Personal development only**

V3.0.1 was the first open source release. Its five lockfiles already selected cross-spawn 7.1.2. DEP-01 upgraded one existing installation from 7.0.6 to 7.1.2 across Windows WR, Linux Perf2 and Client Perf1. V3.0.2 publishes the results and the development governance policy. It adds no runtime features.

| Evidence | Result |
| --- | --- |
| Installed file positions | 3,726 Windows + 3,695 Linux + 3,688 Client = 11,109 |
| Changes to the previous installation | Seven files per role, 21 positions total |
| Compatibility | 94 other locked positions, MCP SDK 1.32.2, Node versions, three Windows startup scripts and 51 WR checks retained |
| Five offline projects | Verified artifacts, cleanup and delivery release in all five |
| Recovery | After task cleanup and delivery, the owner shut down Linux manually. The controller settled the interrupted session on recovery. Two subsequent Linux sessions shut down automatically. Both nodes returned to on-demand operation. |

Developers can fix the verifier or maintenance process in isolated source. One reviewed candidate, a complete build inventory and owner authorization establish the next trusted release. Temporary isolation protects incomplete updates without adding permanent checks to everyday startup.

[Maintenance summary](docs/maintenance/DEP-01-SUMMARY.md) · [Engineering retrospective](docs/maintenance/DEP-01-RETROSPECTIVE.md) · [Governance](SOURCE_GOVERNANCE.md) · [Backlog](docs/maintenance/BACKLOG.md)

DEP-01 closure covers the [three specified advisories](SECURITY.md#dependency-advisories) and the maintenance checks above. These results apply to one existing site. Other environments require independent validation. Production dispatch remains disabled.

## Open work

L-01, M-02, L-02 and L-03 remain unresolved. Only these four items are planned for V3.0.3. The additional review findings in the [backlog](docs/maintenance/BACKLOG.md) remain separate candidates. Independent first-site trust enrollment is planned for V3.1.0. No delivery dates are set.


See [deployment limits](docs/GAPS.md), [privacy](docs/PRIVACY.md), [the SBOM](sbom.cdx.json), [Apache-2.0](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
