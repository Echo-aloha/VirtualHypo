# Security review and reporting

Use an independent host for VH development, regression and authorized offline repair. Never submit VH maintenance as ordinary work. Ordinary projects may not bypass isolation by falling back to the host. Archive recovery verifies the protected DACL, explicit SYSTEM and Administrators entries, masks and flags. Only the equivalent AutoInherited control bit may differ.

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

Windows, Linux and Client now validate the selected project root and its ancestors before reading project contents. The protected owner policy defines a development area and relative exclusions. Identity, link and reparse-point checks remain in effect. A task path is never an authorization.

Use narrow input lists and explicitly exclude sensitive assets with ordinary names. The maintained site passed limited checks for ordinary-user write denial and direct entry enforcement. The [Linux retest](docs/maintenance/V304-SUMMARY.md) covered power observation and safe retirement. See [remaining limits](docs/maintenance/BACKLOG.md).

## Dependency advisories

A version-only OSV lookup of 95 locked npm entries on 2026-12-13 matched `cross-spawn` 7.0.6, a transitive dependency of the MCP SDK. GitHub lists [one critical](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) and two high-severity Windows advisories covering [argument handling](https://github.com/advisories/GHSA-m6qr-m48x-3xhh) and [command handling](https://github.com/advisories/GHSA-w3gc-668g-rf8f). The selected MCP server entry points showed no direct path to the SDK client transport that references this package in the reviewed relative imports. This does not establish non-reachability. The frozen V3.0.0 source preserves the earlier lockfiles. The V3.0.1 source release resolves cross-spawn 7.1.2 in all five locks. DEP-01 is closed for these three advisories only. Isolated stdio tests used real SDK code with stubbed service boundaries. Separate [V3.0.2 maintenance checks](docs/maintenance/DEP-01-SUMMARY.md) verified the existing installation and five offline jobs. The separate V3.0.3 capture fix and its scope are documented above. See [open items](docs/maintenance/BACKLOG.md).

Report concerns privately to the designated maintainer through an approved channel. Until one is published, withhold sensitive details. Include the public source version, affected role and sanitized impact. Do not include credentials, private logs, raw guest output, VM identifiers or operational data in a public issue.
