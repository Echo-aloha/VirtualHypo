# Build inputs by scenario

These data files select frozen source records for the existing offline assembler. They do not create credentials, confer admission, sign an installation or change runtime code. Start with the complete [release manifest](../VERSION_MANIFEST.json) and [binding contract](../docs/BINDINGS.md). The [profile index](index.json) pins each source selection. Verify the release and its hashes through an independent channel.

| Scenario | Windows | Linux | Client | Authority and scope |
| --- | ---: | ---: | ---: | --- |
| first-build | 79 | 67 | 35 | Owner designates an empty target. An independent reviewer authenticates media, target measurements, intended identities and expected rendered bytes. Only the new installation's inputs are eligible. Linux first enrollment remains blocked. |
| maintenance-build | 79 | 67 | 35 | Existing installation owner authorizes an exact change set. Independently read current identity, installed manifest, settlement and previous generation. Preserve the same authorities and require a separate verified maintenance transaction. |
| replay | 222 | 298 | 93 | Authorized archivist uses complete original role registry with genuine historical inputs and archived expected bytes, in a disconnected private copy. No service registration, credential reuse or restore to a running installation. |

## What is included

The [panel build](../verification/harness-panel/README.md) supplies generated HTML separately for each role. These counts cover source records only. Both build modes select exactly the same functional sources for this version, with different registry identifiers and approval digests. This prevents using one plan for the other. The full registries remain intact.

- All image entries are mandatory. Both controllers include base/package.json, its lock and native build.ps1, ControllerHost.cs and PipeEndpoint.cs.
- Windows adds base/native/C1Channel.cs and all 26 guest/windows project files. The deployable release still needs the five verified binary outputs and local enrollment input described in [WR](../windows/WR.md). Its release template and historical transaction scripts stay outside the compilation set. They must be independently verified and approved when applicable.
- Linux adds the 22 lastKnown logical inputs from [the guest table](../linux/guest-inputs.json). For M-01, first-build and maintenance-build pair `guest-observed/d_supervisor.py` with `base/guest/d_checks.py` and `base/guest/vh3-preflight.service`. Never substitute the kit pair. Its checks lack `check_launch()` and its unit lacks the D-Bus precheck. The replacements are unverified on the guest. The assembler checks hashes and fields only. Reject mixed selections before rendering and do not reuse prior approvals. See [Linux compatibility](../linux/README.md). Both HISTORIC slots in linux-fresh-runtime remain mandatory for an enrolled successor. A site without a predecessor must stop before rendering these values.
- Client uses the complete selected image including its own npm declarations. Its incremental ZIP builder is only for an authenticated predecessor. No old Client ZIP is required for source staging.

## Procedure for an authorized offline lab

1. Verify the complete role registry and assembler as in [AI deployment](../AI_DEPLOYMENT.md). Check the profile index digest, mode, role, source, masterSHA256 and profile SHA-256 against the independently approved release. Cross-check every selected record against the master, including logical path, stored name, kind, digest and ordered tokens. Reject any missing or additional entry, case alias or unknown mode. Never edit the master.
2. Create an empty, private, non-linked staging root for one role and mode. Copy that role's original tools/assemble.py to tools/assemble.py within the new root. Copy the selected profile bytes exactly to source.json there. Copy each approved stored file from the role under the same relative path, with no line-ending changes or links. For replay use the complete role registry. Do not copy a .git directory.
3. Verify the staged tool, profile and every input again. Run the unmodified assembler from the staging root with the approved **profile** SHA-256. This no-output mode checks all selected inputs. Review the resolved plan separately from the complete role source check.
4. For approved renders, the plan must match the mode-specific source string and include every selected path and field. Require a second authority for expected output hashes. Use the [render command](../docs/BINDINGS.md) against a new external directory. No partial or ad hoc subset is valid. A missing value blocks the render. Never substitute a historical site value for a new target. All runtime identity, release, parent, policy and permission checks remain mandatory.
5. Re-read the result, record exact digests, then follow [build rules](../DEPENDENCIES.md). A completed build remains outside the trusted installation until independent verification and authorization. First-build and maintenance-build do not select service transition scripts. Those operations require a separate target-specific plan and every guard in the relevant original script.

The profile binding is procedural. The unchanged assembler checks the approved digest supplied to it. It cannot decide which party is trusted or approve a scope for itself. No profile can cure missing enrollment evidence.

## Cross-platform handoff

Both current build profiles include each role's handoff module. Use the separate [Gate source](../common/handoff/Gate.cs) and [provisioning source](../common/handoff/Provision.ps1) with reviewed host inputs. Verify the compiled image and its pinned location in an authorized deployment. Never copy operational coordination records or replace an existing ledger with empty state. The [maintenance checks](../docs/maintenance/V307-OwnerChecks.ps1) are validation functions, not a live entry point.
