# Prerequisites and sizing

Use this as a read-only qualification sheet. A passing host inventory does not confer deployment authority. The exact host build, CPU model, total RAM and minimum physical disk capacity have not been established as portable requirements.

## Host platform

**Required by this source.** An x64 Windows host with Hyper-V, its PowerShell management module, VM services, local service control, Task Scheduler, protected NTFS paths, Windows identities and DPAPI. The Windows G1 check requires a Generation 2 VM with configuration version **12.0** exactly, local HGS mode, vTPM and Windows Secure Boot. Check supported versions before creating anything. Do not upgrade an existing VM for this check.

```powershell
Get-ComputerInfo -Property WindowsProductName,OsBuildNumber,OsArchitecture,HyperVisorPresent
Get-Command Get-VMHostSupportedVersion,Get-VMSecurity,Get-HgsClientConfiguration
Get-VMHostSupportedVersion
Get-CimInstance Win32_OperatingSystem | Select-Object FreePhysicalMemory
Get-Volume | Select-Object FileSystem,SizeRemaining
```

Use only read permissions already granted. Keep inventory local. Hyper-V requires firmware virtualization, SLAT, VM monitor extensions and hardware-enforced data execution prevention. See [Microsoft hardware requirements](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/host-hardware-requirements) and [feature availability](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/get-started/install-hyper-v).

**Recommended starting point.** A supported Windows 11 Pro or Enterprise x64 build advertising configuration 12.0 on a dedicated lab host. Microsoft lists 12.0 for Windows 11 24H2 and Windows Server 2025 in its [configuration matrix](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/deploy/upgrade-virtual-machine-version-in-hyper-v-on-windows-or-windows-server). That matrix alone does not qualify Server or any client build for VirtualHypo.

## Reference profiles and enforced checks

Values below are source constraints. PowerShell GB values are binary GiB. They refer to different resources and phases. Never add them together as an advertised minimum.

| Profile | Guest | Storage and host checks |
| --- | --- | --- |
| Windows persistent runtime | 4 vCPUs, fixed 8 GiB, activated Windows 11 Pro x64. Secure Boot, vTPM, measured recovery and boot evidence. | 96 GiB sealed VHDX parent and differencing child. Selected direct storage requires online writable NVMe, GPT and NTFS with bound volume, directory and file IDs. Guest workspace uses NTFS. G1 tests 32 GiB free for runtime or 129 GiB for its non-runtime path. Direct preflight requires child size below 88 GiB and 32 GiB free plus 100 GiB minus current child size on first start. |
| Linux | Generation 2, 2 vCPUs, fixed 4 GiB, 32 GiB dynamic parent and differencing runtime. Ubuntu 24.04 series amd64, systemd, cgroups, Hyper-V sockets, Microsoft UEFI Certificate Authority Secure Boot. | Adapter capacity checks require 9 GiB free host RAM while off, 4 GiB while running and 60 GiB free on the bound host volume. The historical installer references 24.04.5 media. The recovered [seed helper](docs/SEED_MEDIA.md) requires Windows IMAPI2FS COM and permitted PowerShell Add-Type compilation. |

Check [Windows G1](windows/image/deploy/windows-g1.ps1.in), [runtime budget](windows/image/deploy/windows-runtime-state.ps1.in), [volume checks](windows/image/deploy/windows-runtime-volume.ps1.in), [Linux VM creation](linux/maintenance/install-workstation.ps1.in) and [Linux adapter](linux/image/A1C/Adapter/dev-adapter.ps1.in). Budget separately for base images, staging, host workload, recovery copies and preserved incidents. Use one platform at a time during qualification.

## Dependencies the operator supplies

- Obtain licensed [Windows media](https://www.microsoft.com/software-download/windows11) and [Ubuntu media and signed checksum files](https://releases.ubuntu.com/24.04/) from their publishers. Confirm virtualization rights and activation for each guest. Verify release signatures and approved hashes on a separate trusted acquisition machine.
- Host scripts use Windows PowerShell 5.1 and [PowerShell 7](https://learn.microsoft.com/en-us/powershell/scripting/install/installing-powershell-on-windows) with 7.5 required by Linux maintenance. Historical setup includes a WSL Ubuntu password-hash helper. It cannot replace guest isolation. Use [Python 3.11+](https://www.python.org/downloads/) for offline assembly.
- Host [Node.js](https://nodejs.org/en/download/archive) reference versions are 24.22.1 for Linux and Client, 24.23.0 for Windows. Use npm supporting lockfile v3 and an approved offline cache. Each native R1 uses the x64 .NET Framework compiler and System.ServiceProcess. The Windows adapter targets net10.0 x64. Obtain the [SDK and runtime](https://dotnet.microsoft.com/en-us/download/dotnet/10.0) independently.
- Windows [media policy](windows/base/deploy/windows-tools.ps1.in) references Python 3.14.9 amd64, Node 24.23.0 and .NET SDK 10.0.404. For C/C++ obtain an authorized offline [Visual Studio Build Tools](https://visualstudio.microsoft.com/downloads/) layout with MSVC x64 and Windows 11 SDK 26100. Verify signatures and policy hashes. This SDK reference does not identify the original adapter build SDK.
- Linux [tool policy](linux/base/tools.json.in) checks Python 3.12.3, Node 24.22.1, Bash 5.2.21, GCC/G++ 13.3.0 and Make 4.4.1. Verify exact package and path expectations before staging. Missing versions require review. Do not silently substitute.
- Guests have no ordinary network adapter or external route. Host-local pipes and Hyper-V socket services are role-specific. No internet or shared host filesystem is needed for tasks. Optional Linux graphical maintenance uses enhanced transport, separate verification and no new drive or network redirection.

## Authority and evidence

The agent needs permission to inspect local files and hashes, use Git and a terminal, stage isolated builds and collect local receipts. Ordinary work uses a non-administrator identity. Explicit operator approval is required for elevation, Hyper-V resources, storage, service registration, accounts, ACLs, keys, enrollment, recovery and removal. Keep all secret input outside agent prompts.

**Verified scope.** Historical use covered one private installation. No vendor-wide hardware compatibility, clean installation, full independent compilation or production qualification has been established. See [known gaps](docs/GAPS.md).
