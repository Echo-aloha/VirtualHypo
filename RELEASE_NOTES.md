# VirtualHypo V3.0.1 — Initial Open Source Release

**Source Release · [Apache-2.0](LICENSE)**

VirtualHypo provides isolated Hyper-V workspaces, controlled file exchange, verified artifact delivery and trusted recovery for AI agents. This first public source release includes Windows WR, Linux Perf2 and Client Perf1, along with templates, assembly tools and operator documentation. It includes no guest images, third-party runtimes or credentials.

## Security maintenance

- **DEP-01** updates the MCP SDK transitive dependency `cross-spawn` from 7.0.6 to 7.1.2 in all five lockfiles. The update covers the [three specified Windows advisories](SECURITY.md#dependency-advisories). Other locked dependencies are unchanged. Isolated stdio checks used the actual SDK with simulated service boundaries.
- **L-01 remains open.** The calling harness must independently authorize the workspace and check the project root and its ancestors. Do not enable unattended capture without these controls. See [project input limits](SECURITY.md#project-input-boundary-l-01).
- Linux build profiles select the checks and preflight unit that match the supervisor at source level. Final guest readback of both remains unverified. See [M-01](linux/README.md).

## Deployment boundary

Operators must prepare the [required environment](PREREQUISITES.md) and use an AI agent with local engineering capabilities for [AI-Assisted Deployment](AI_DEPLOYMENT.md). V3.0.1 does not provide a fully verified path to independent trust enrollment on a blank host. Never invent prior records, bypass checks or weaken security settings. First-site trust enrollment and AI-assisted deployment support are planned for V3.1.0, without a release date.

## Verification and known limits

V3.0.1 has not been deployed, independently compiled or fully qualified on a live system. Independent dynamic security testing and a comprehensive third-party vulnerability assessment remain outstanding.

**Historical evidence applies to the internal V3.0.0 baseline only.** The author uses that version daily. Historical Windows release checks passed 12 cases. A recorded run closed eight jobs with six successes, one expected compilation failure and one PowerShell policy denial. All eight had confirmed cleanup and release. Linux and Client validation covered cold operation, CLI/MCP and artifact delivery on that installation.

- No independently verified clean compile, first trust enrollment, third-party deployment or complete rebuild. The exact original adapter SDK distribution and Framework compiler are unverified.
- The Windows guest's final state and 17 of 22 Linux guest inputs lack final readback. Five Linux inputs have historical observations. Protected Linux installation evidence was historical with a service binding check. Experimental Linux alternatives are excluded.
- Windows host reboot checkpoints and the entire abnormal recovery chain remain open. An earlier incident remains INDETERMINATE, G3 UNRESOLVED, initial cause UNKNOWN. The policy-denied task is not a success.
- No new live guest or database inspection was performed for this package. No off-host disaster recovery or production qualification. Isolation is not a guarantee against VM escape.

See [deployment limits](docs/GAPS.md), [privacy](docs/PRIVACY.md), [security](SECURITY.md), the [SBOM](sbom.cdx.json), [licensing](LICENSING.md) and [third-party notices](THIRD_PARTY_NOTICES.md).
