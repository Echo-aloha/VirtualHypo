# Linux Perf2

[Prerequisites](../PREREQUISITES.md) · [Bindings](ASSEMBLY.md) · [Trust](../docs/TRUST.md) · [Hold points](../docs/GAPS.md)

The image contains 37 selected source or configuration inputs. Use image/Controller with its own R1, approved Node and offline dependencies. Keep image/Adapter and image/A1C/Adapter separate. Each has its own communication and admission logic. Do not merge the two C1Channel.cs or dev-adapter.ps1 files. Preserve the ACL checks in Adapter/dev-common.ps1.in.

## Supervisor and preflight compatibility (M-01)

Do not combine [the observed supervisor](guest-observed/d_supervisor.py.in) with [the original kit checks](kit-original/d_checks.py). On an idle `hello` the supervisor imports `check_launch()`. The kit lacks this function, so the import fails and the supervisor fences itself. Both build profiles select [the compatible checks](base/guest/d_checks.py) and [matching preflight unit](base/guest/vh3-preflight.service), which orders D-Bus and checks system-bus readiness. The kit paths remain historical evidence only. Both replacements are source selections with final guest readback **UNVERIFIED**. Neither profile establishes deployment readiness.

## Commissioning review order

1. Verify Ubuntu amd64, systemd, tool policy, Hyper-V sockets and the [VM profile](../PREREQUISITES.md). The historical setup builds a CIDATA image, disables ordinary networking and checks Secure Boot. [The installer](maintenance/install-workstation.ps1.in) requires the [recovered seed helper](../docs/SEED_MEDIA.md), legacy revocation and independently pinned media. See [first site versus successor](../docs/LINUX_FIRST_BOOT.md). **Stop on a new installation.**
2. Review [identity provisioning](maintenance/workstation-identity.ps1.in) and [host initialization](maintenance/workstation-host-init.mjs.in). The approved installation must reconcile VM and database identities, administrator, permit, predecessor seal, writer epoch, high-water values, service roots and protected files. Only the authorized identity path can allocate new IDs.
3. Use [guest-inputs.json](guest-inputs.json) to distinguish each of the 22 kit inputs from the selected source for review. Resolve logical paths through source.json. Preserve kit-original, guest-derived and guest-observed separately. Inspect [the guest installer](maintenance/install-workstation-guest.py.in) for entry names, systemd units, distinct maintenance and task keys, version checks, permissions and tools.json. The last known project_store.py differs from its kit input. The final d_checks.py and preflight service remain unverified.
4. [Staging](maintenance/stage-workstation-runtime.ps1.in) expects an earlier signed inventory and guest archive. [Service registration](maintenance/register-workstation-runtime-closed.ps1.in) checks a previous disabled service path. Preserve the independent source and registration gates. A new target requires approved provenance and a first-install design.
5. Review [registration publication](maintenance/publish-workstation-registration.mjs.in) and the [runtime reader](image/Controller/src/linux-fresh-runtime.mjs.in). Verify registration facts, signing-key pin and signed authorization, canonical bytes, permit history, distinct task and maintenance key digests, file identity and guest_head continuity. Keep admission closed until an authorized operator accepts the evidence and the [acceptance plan](../docs/ACCEPTANCE.md).

Optional owner desktop access requires a verified maintenance hold, a ready enhanced service and confirmed XFCE display. Allow only approved text clipboard behavior. No new drive or network redirection. Unattended jobs do not use a desktop.
