# Linux first enrollment and successor recovery

**Decision for a blank site.** Stop before issuing credentials, sealing media for enrollment or invoking a provisioning script. The media writer is available. There is no approved independent first-domain issuer in this release. The word “fresh” in a script name does not establish suitability.

For either scenario, confirm the [M-01 pairing](../linux/README.md) before staging. The observed supervisor requires `check_launch()` and the matching preflight unit checks D-Bus. The original kit pair is incompatible with that supervisor. Reject the combination even if individual hashes match. The selected base files still need guest verification.

## A. New installation with no predecessor

| Step | Agent task and evidence | Decision |
| --- | --- | --- |
| A1 | Have the operator nominate an empty lab, identify the host and resource owner, and verify [prerequisites](../PREREQUISITES.md). Resolve paths without inventing target identities. Record an inventory locally. | Read only. Stop on any existing domain, VM, unknown custody or incident hold. |
| A2 | Authenticate publisher media and tool packages independently. Verify the full source and then the Linux [first-build profile](../assembly/README.md). Inspect the 22 guest candidates against [their provenance](../linux/guest-inputs.json). | Source verification is available. Never request a prior site's authorization files. |
| A3 | On a separately approved offline Windows build host, qualify the [seed helper](SEED_MEDIA.md) with harmless fixtures. Record file readback and negative cases. | An ISO is transport only. A successful check grants no authority. |
| A4 | Review the planned Gen 2 guest, 2 vCPUs, fixed 4 GiB, 32 GiB dynamic system disk, UEFI CA Secure Boot, no ordinary NIC, no automatic checkpoints and an exclusive host namespace. Have an operator approve ownership, sealing, rollback limits and the new issuer. | **Blocked for first enrollment.** No supported authority currently establishes the first ledger floor, guest head and evidence kind without predecessor evidence. Do not allocate those identities by hand. |
| A5 | After a separately approved implementation and validation only, reconcile the real VM and firmware identity, protected empty store, distinct key purposes, service identities, role bridge and guest measurements. Require independent approval before publishing registration or starting acceptance. | Remain closed if any item lacks evidence. No such implementation is shipped here. |

### What the historical path established

Earlier Linux environments used offline seed media and an authenticated first boot. The early Gen 2 channel rollout used copies of existing recovery and maintenance images, new disk identifiers on the copies, a VM identity obtained from Hyper-V, fresh role identifiers, random channel material and a bound hello. The next supervised stage rotated the controller instance, advanced the epoch and confirmed the installed guest store. The initial integrated controller then verified actual earlier task, result and cleanup records before accepting the prior history. This was a sequence of real transitions. The historical stage numbers and counters are not initialization defaults.

The current [low-level initializer](../linux/base/deploy/initialize.mjs.in) can create empty databases. It cannot issue an installation grant, attest a predecessor, or establish an independently approved guest head. It must not be used as a shortcut. Existing lower bounds in controller and guest checks remain in force.

## B. Existing installation, retirement or successor

This is a dependency map for an authorized recovery operator. Prefer ordinary recovery of the same instance when its verified state permits it. Do not convert an unresolved installation into a first install.

1. Reconcile active requests, receipts, unacknowledged delivery, preserved assets and operator holds. Confirm the exact supported transition. Require owner-authorized revocation, an isolated predecessor and evidence that continuation cannot occur. Keep prior disks and ledgers intact.
2. Review [installation preconditions](../linux/maintenance/install-workstation.ps1.in) and [identity selection](../linux/maintenance/workstation-identity.ps1.in). Independently pin old-domain and parked-instance evidence, consent, target VM and source inputs. Require distinct new identifiers and an unoccupied protected directory. Read all inputs locally from the approved authority.
3. Validate [host initialization](../linux/maintenance/workstation-host-init.mjs.in) and [guest commissioning](../linux/maintenance/install-workstation-guest.py.in) together. Review their checks on archived intent, owner, firmware, epoch, initial high-water mark, service, tools, policy and separate keys. The host creates its ledger and pause marker under explicit authorization. The guest checks the offline kit, creates its own store and reports the measured chain. Do not transfer a consumed grant.
4. [Runtime staging](../linux/maintenance/stage-workstation-runtime.ps1.in) and [registration](../linux/maintenance/register-workstation-runtime-closed.ps1.in) require the applicable prior service and signed inputs. Verify the original service is in its required state, its replacement path, ACL proof and the distinct A1C and Adapter channels. Keep ordinary admission closed.
5. Match [registration publication](../linux/maintenance/publish-workstation-registration.mjs.in) with [the runtime reader](../linux/image/Controller/src/linux-fresh-runtime.mjs.in). The publisher records a canonical registration digest and public-key pin. Opening evidence uses a separate signing step. Re-read the protected binding, permit history, actual guest_head instance and high-water mark. Fail closed on stale, mismatched, replayed or unavailable evidence.
6. Require authorized closed-state checks, owner-approved opening and [acceptance](ACCEPTANCE.md). Preserve independent receipts and verify natural retirement. Historical operations are usable only when **all** their actual prerequisites and approved values match. Never reconstruct a missing predecessor from this document.
