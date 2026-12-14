# Security review and reporting

**Scope.** The source review is supplemented by limited maintenance acceptance at one existing site. The package retains platform-specific admission, service peer checks, manifest verification, task restrictions, offline exchange, cleanup and recovery evidence. Reversible template changes were checked against the frozen inputs. Static inspection does not establish absence of defects or validate a deployed system.

| Boundary | Review outcome and required control |
| --- | --- |
| Host and build | The operator controls the host, trusted compiler, media and approval channel. Independently review and pin all executable inputs. Never load a privileged service from an agent-writable tree. |
| VM and guest | Preserve both dedicated service paths, measured identities, isolation policies, resource limits and zero ordinary guest NICs. VM escape or host compromise remains possible. |
| Binding and identity | Structural and digest checks cannot determine whether a literal is safe in its language or a signer is authoritative. Have an independent reviewer validate every binding. Treat credentials as local secrets. |
| Transfer and cleanup | Accept only explicit relative artifacts. Check digest, size and cleanup receipt before release. Treat returned text and files as untrusted. Retain incident evidence if settlement is unclear. |
| Recovery | Maintain admission closure on an unverified archive, inconsistent ledger or uncertain predecessor. Never reset a generation or remove a refusal to obtain a passing result. |

**First-site deployment restrictions.** The seed utility has been recovered. The Linux first-domain issuer and the Windows WR commissioning sequence still require independent approval. An attempt to reuse another site's trust history or self-approve the output would invalidate the security model. Review [the deployment limits](docs/GAPS.md). There is no independent full-system security or fault-recovery qualification. No independent dynamic security test or full dependency vulnerability scan has been completed.

## Project input boundary (L-01)

Client, Linux and Windows project capture filter names relative to the selected root. They do not apply the same sensitive-name exclusions to the root or its ancestors. Link, identity and file-change checks do not close that gap. Capture reads files with the submitting user's permissions before service admission. Task authorization does not approve a host directory. A readable file can therefore be included unintentionally, even with an explicit relative include list.

Require the calling harness to enforce an independently approved canonical workspace boundary, check every ancestor and use a dedicated staging directory containing only reviewed inputs. Check the exact file list before submission. If this cannot be enforced, do not allow unattended project capture. Treat a rejected submission as insufficient proof that no local files were read.

## Dependency advisories

A version-only OSV lookup of 95 locked npm entries on 2026-12-13 matched `cross-spawn` 7.0.6, a transitive dependency of the MCP SDK. GitHub lists [one critical](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) and two high-severity Windows advisories covering [argument handling](https://github.com/advisories/GHSA-m6qr-m48x-3xhh) and [command handling](https://github.com/advisories/GHSA-w3gc-668g-rf8f). The selected MCP server entry points showed no direct path to the SDK client transport that references this package in the reviewed relative imports. This does not establish non-reachability. The frozen V3.0.0 source preserves the earlier lockfiles. The V3.0.1 source release resolves cross-spawn 7.1.2 in all five locks. DEP-01 is closed for these three advisories only. Isolated stdio tests used real SDK code with stubbed service boundaries. Separate [V3.0.2 maintenance checks](docs/maintenance/DEP-01-SUMMARY.md) verified the existing installation and five offline jobs. Neither exercise resolves L-01 or qualifies all security and recovery scenarios. See [open items](docs/maintenance/BACKLOG.md).

Report concerns privately to the designated maintainer through an approved channel. Until one is published, withhold sensitive details. Include the public source version, affected role and sanitized impact. Do not include credentials, private logs, raw guest output, VM identifiers or operational data in a public issue.
