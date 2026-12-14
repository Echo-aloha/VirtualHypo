# Windows WR

[Prerequisites](../PREREQUISITES.md) · [Bindings](ASSEMBLY.md) · [Release selection](WR.md) · [Hold points](../docs/GAPS.md)

Read [first commissioning](../docs/WINDOWS_FIRST_BOOT.md) and [media inventories](../docs/WINDOWS_MEDIA.md) before selecting a deployment path. The selected runtime lives under image. The development source and tests live under base. The target is a separately owned Generation 2 Windows 11 Pro guest and dedicated host services. Do not reuse a personal VM. A privileged operator must approve the exact parent image, disk layout, identities, service topology, licensing, quota and recovery plan.

1. Review the native bridge, guest project and offline tools in [build inputs](../DEPENDENCIES.md). Confirm the media signatures against windows-tools.ps1.in. Prepare a clean-room inventory using [WR](WR.md).
2. Review [channel provisioning](base/deploy/windows-channel.ps1.in). It expects a running isolated guest, channel-release directory and approved channel-release.json. It installs and starts services. It cannot establish its own media trust. **Stop** without an approved first-parent and media production procedure.
3. Review [G1](image/deploy/windows-g1.ps1.in) against the sealed, read-only parent and measured reference. Check config version, local protection, firmware, guests, absence of ordinary NICs and checkpoints, disk topology, ACLs and capacity. G1 also pins the specific BitLocker status and protector evidence of the historical layout. Do not disable encryption, change protectors, edit activation or alter recovery settings to satisfy it. Stop on mismatch.
4. Require a reviewed first-domain plan for the Windows authority, independent ledger, restricted task account, work volume, separate service principals and Harness enrollment. [Trust](../docs/TRUST.md) covers the closed admission boundary. Use [windows-harness.ps1.in](image/deploy/windows-harness.ps1.in) only after rendering, signing off the full service binding and reviewing its Enroll and Check modes. The client acquires its local user credential through the Harness.
5. In an approved installation validate G1, closed G2 reservation and G3 lifecycle evidence, then [acceptance](../docs/ACCEPTANCE.md). A reusable work volume may remain only if task content is gone, processes have exited and the protected root verifies. A failed handoff or uncertain archive blocks a successor.

Neither the historic automatic installer nor a maintenance transaction is a complete first-install plan.
