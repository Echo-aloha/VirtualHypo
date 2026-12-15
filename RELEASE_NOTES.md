# VirtualHypo V3.0.4 — Security, Reliability and Owner Control Update

2026-12-15 · Public source release · Apache-2.0

V3.0.4 follows public V3.0.2. It includes the owner controls and fixes from the V3.0.3 maintenance milestone, plus the Linux idle shutdown correction. There was no separate public V3.0.3 release.

## What changed

- **Local owner control.** A PowerShell 7 and WPF panel manages a shared development directory, relative exclusions and a master switch. Turning the switch off blocks new work and requests cancellation. Undelivered artifacts can expire. Re-enabling requires confirmed cleanup and retirement.
- **Project capture.** Windows, Linux and Client check the root, sensitive ancestors, owner boundaries and file identity before reading content.
- **Windows cleanup and builds.** Verified task files can be removed even when read-only. C and C++ builds accept an exact `msvc.version` or select the highest complete x64 toolset. A missing pin fails compilation without fallback.
- **Transmission tests.** Fault injection stays in test fixtures. Normal error handling and settlement remain available.
- **Linux idle shutdown.** An idle Controller now records trusted OFF after takeover even when there is no pending session. The panel can confirm a clean stop without a fabricated session-end event.

## Verification and limits

At one existing site, the earlier milestone covered 12 live jobs. Eight succeeded, three confirmed cancellation and one failed compilation as expected. All 12 confirmed cleanup. Seven delivered files matched their digests.

The Linux correction passed 22 isolated cases and a separate direct-service check. With the switch off, admission remained closed, storage was readable, neither VM woke, and no job, upload or business session was created. The service stopped naturally and the owner restored on-demand use. Archived ordinary-user write-denial and Windows direct-entry results were checked against the current installation.

Reboot persistence while disabled, cancellation during queueing and upload, real cleanup failures, coexisting MSVC versions on hardware and complete Codex and AGY desktop workflows remain outside full live coverage. First-site trust enrollment remains unqualified. Production dispatch is disabled. DEP-01 remains closed with cross-spawn 7.1.2 in all five unchanged dependency locks.

[Owner guide](owner/README.md) · [Site acceptance](docs/maintenance/V304-SUMMARY.md) · [Deployment limits](docs/GAPS.md) · [Open items](docs/maintenance/BACKLOG.md)

## Downloads

Use `VirtualHypo-v3.0.4-source.zip` with `SHA256SUMS.txt` and `sbom.cdx.json` from this release. The checksums refer to the named assets. The source archive contains no site credentials, service registration or deployment authorization.
