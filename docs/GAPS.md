# Deployment limits in V3.0.1

V3.0.1 is the first public source release. The following restrictions apply to installation and activation. Independent first-site trust enrollment is planned for V3.1.0. Until it has been qualified, do not use historical migration records or bypass prerequisites on a blank host.

| Area | Recovered or verified | Before deployment |
| --- | --- | --- |
| Linux media | [Original utility](SEED_MEDIA.md) restored byte for byte. Host interface, storage constraints and fixture qualification are documented. | New ISO creation and member readback have not been run. |
| Linux guest selection (M-01) | The original kit lacks `check_launch()` required by the observed supervisor at idle `hello`. The incompatible pairing can trigger an import failure and a fence. Both profiles now use the [base checks and matching unit](../linux/README.md). | Do not deploy or maintain the mixed set. Final readback of both replacements remains UNVERIFIED. Verify D-Bus readiness, preflight and an idle hello in an authorized isolated lab. |
| Linux first enrollment | [History and operator flow](LINUX_FIRST_BOOT.md) distinguish a blank site from a successor. A low-level initializer and the authenticated migration mechanism exist. | No approved independent first-domain issuer or evidence format covers a site without a predecessor. The selected runtime still requires authenticated ledger inputs. Changing this requires separate review. |
| Windows | [Commissioning](WINDOWS_FIRST_BOOT.md) and [media rules](WINDOWS_MEDIA.md) recover initial VM creation, reference measurement, protected services, G1 and the first closed authority. | The channel construction steps and one-off continuity procedure were recovered. The full historical inventory and a portable, independently approved reference procedure are still unavailable. Approve the reproducible initial media set, target reference procedure, A2 service transition, first storage policy and authority staging sequence for WR. |
| Assembly | [Scenario profiles](../assembly/README.md) remove unrelated historical tests and transactions from build input selection. The existing assembler is unchanged. | No role may bypass its remaining trust checks. Plans and output digests require independent approval. Fixture execution and end-to-end rendering on an isolated target remain unverified. |

The Client historical comparison still requires a previous module. A Linux snapshot diagnostic requires historical observations and a preparation fragment outside the release. These are regression prerequisites, not required inputs for a new user's source build. No live observation or private archive should be supplied for a blank site.

The [version manifest](../VERSION_MANIFEST.json) retains independent validation limits. UI installers, automated removal, broad compatibility testing and a repeat of the private installation are not required to address the specific gates above.
