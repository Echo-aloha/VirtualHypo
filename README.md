# <img src="assets/brand/virtualhypo.png" width="64" height="64" align="absmiddle" alt=""> VirtualHypo

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-24577a)](LICENSE)  [简体中文](README.zh-CN.md)

**On-demand Hyper-V virtual machines for AI coding agents.**

Keep your source on Windows. Run builds and tests in a Linux or Windows VM, then bring back only the files you need. Use the CLI from PowerShell or give your agent the same controls through five MCP tools.

> “Run this project's tests with its Python dependencies in a fresh environment. Save the test report here and leave my local Python installation alone.”

With the [example instructions](#choosing-a-guest), your agent can choose Linux for this task. VirtualHypo starts the configured guest, transfers files over OpenSSH and checks for idle shutdown after 15 minutes by default. For MSVC or Win32 builds, use a Windows guest instead.

You provide the VMs. One is enough. No custom guest agent or always-on VirtualHypo service is required.

[Setup](#setup) · [First task](#first-task) · [Connect an agent](#connect-an-agent) · [CLI and MCP](#reference) · [Troubleshooting](#troubleshooting)

```mermaid
flowchart TB
  A[AI coding agent] -->|MCP stdio| V
  U[PowerShell user] -->|CLI| V
  subgraph H[Windows host]
    V[VirtualHypo] -->|Power and checkpoints| P[Hyper-V]
    V -->|Push, execute, pull| S[OpenSSH]
  end
  P --> L[Linux VM]
  P --> W[Windows VM]
  S <--> L
  S <--> W
```

**One guest at a time.** Multiple tasks can share a guest. If another configured VM is running, VirtualHypo will return `VM_BUSY` when asked to start a different one. It will not shut down the other VM for you.

## Setup

### 1. Prepare the host and install from source

Use a Windows host with Hyper-V, the Hyper-V PowerShell module, Windows PowerShell 5.1, OpenSSH Client (`ssh.exe`), Node.js and npm. The project declares Node.js `>=22.13` in `package.json`. We tested with **Node.js 24.22.1**. Use a Windows account that can manage the VMs. Idle shutdown also requires that account to be able to create a local process through WMI.

Download and extract the source archive or clone the repository with Git. Keep the folder in a stable location so your MCP client can find it. In PowerShell, run these commands from the repository root.

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
$vhCli = (Resolve-Path .\src\cli.mjs).Path
function Invoke-VirtualHypo { node $vhCli @args }
Set-Alias -Name vh -Value Invoke-VirtualHypo -Scope Local
```

The alias lasts for this session. In another shell, repeat the last three lines from the repository root or use `node .\src\cli.mjs status` directly.

### 2. Prepare each VM

Create the guests in Hyper-V Manager, install their operating systems and configure a network the host can reach. Choose stable IP addresses or resolvable hostnames. Allow SSH from the host and enable normal guest shutdown through Hyper-V integration services. VirtualHypo does not install operating systems, configure firewalls or provision toolchains.

| Guest | Requirements |
| --- | --- |
| Linux | OpenSSH server starting at boot ([Ubuntu example](https://ubuntu.com/server/docs/how-to/security/openssh-server/)), Bash, GNU tar, coreutils and findutils. Login detection uses `who`, readable utmp and `loginctl` on systemd systems. |
| Windows | [OpenSSH Server](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse) with `sshd` starting automatically, Windows PowerShell 5.1 with `Add-Type` allowed, and `tar.exe` on PATH. |

Use a guest account with a writable work directory. Install Git, Python, Docker Engine or MSVC inside a guest only when a task requires it. The host uses the npm `tar` library. Host `tar.exe` and WSL2 are needed for the local test suite, not for normal transfers.

In host PowerShell, list the VM IDs. From each guest console, check the IP address or hostname you will use for SSH.

```powershell
Get-VM | Select-Object Name, Id, State
```

### 3. Set up SSH trust

**Let the guest authenticate you.** Create a dedicated login key on the host. VirtualHypo ignores your personal SSH configuration and disables the SSH agent. For unattended use, the key must work without a passphrase prompt. If you create a key for this setup, press Enter twice when prompted for a passphrase. Choose an unused filename, restrict access to the private key and keep it outside every project.

```powershell
$vhHome = Join-Path $HOME '.virtualhypo-next'
New-Item -ItemType Directory -Force -Path $vhHome | Out-Null
$key = Join-Path $vhHome 'guest_ed25519'
ssh-keygen -t ed25519 -f $key
$key.Replace('\','/')
Get-Content "$key.pub"
```

The last two commands print the private key **path** for `config.json` and the **public key** to install on the guest. Keep the private key file on the host.

- **Linux** · Append the public key as one line in the guest user's `~/.ssh/authorized_keys`. Use permissions `700` on `~/.ssh` and `600` on the file.
- **Windows** · Follow [Microsoft's key and ACL instructions](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_keymanagement). Administrator accounts typically use `%ProgramData%\ssh\administrators_authorized_keys`.

**Let the host authenticate the VM.** Verify the SSH server from a trusted VM console, such as Hyper-V Manager. For Ed25519, use `ssh-keygen -lf` to see the fingerprint, then print the host public key. Use the corresponding `.pub` file for other key types.

Linux guest

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
cat /etc/ssh/ssh_host_ed25519_key.pub
```

Windows guest (PowerShell)

```powershell
$hostPub = "$env:ProgramData\ssh\ssh_host_ed25519_key.pub"
ssh-keygen -lf $hostPub
Get-Content $hostPub
```

On the Windows host, create or edit `known_hosts` in `$vhHome` (UTF-8, no BOM or extension). For each VM, enter its configured SSH address followed by the first two fields of the **host public key** printed by `cat` or `Get-Content`. Replace the address and Base64 placeholder for each guest. If the host key type differs, replace `ssh-ed25519` too. Keep existing entries for other hosts. A `SHA256:…` fingerprint cannot be used as key data.

```text
192.0.2.10 ssh-ed25519 <verified-linux-host-key>
192.0.2.11 ssh-ed25519 <verified-windows-host-key>
```

For a nondefault port, use `[guest.example.org]:2222` in the first field. If you see `SSH_KEY`, check the address and verify the host key again through the VM console before updating the entry.

### 4. Configure VirtualHypo

Create `%USERPROFILE%\.virtualhypo-next\config.json` as UTF-8. Replace the key path with the path printed above, and replace the example GUIDs, addresses and users. Remove unused entries. Each GUID must be unique. The default SSH port is 22.

```json
{
  "idleShutdownMinutes": 15,
  "sshKey": "C:/Users/Example/.virtualhypo-next/guest_ed25519",
  "vms": {
    "linux": {
      "vmId": "00000000-0000-4000-8000-000000000001",
      "os": "linux",
      "host": "192.0.2.10",
      "user": "dev"
    },
    "win": {
      "vmId": "00000000-0000-4000-8000-000000000002",
      "os": "windows",
      "host": "192.0.2.11",
      "user": "dev",
      "port": 22
    }
  }
}
```

## First task

In the same host PowerShell session, run `vh status`. It lists the configured VMs and probes SSH on running guests without starting any VM. If the list is empty, check your configuration and Windows user profile.

**Choose one** of the following examples. Use your own aliases if you changed `linux` or `win` in the configuration.

| Guest | Command | Expected in `stdout` |
| --- | --- | --- |
| Linux | `vh exec linux 'uname -a'` | Linux kernel information |
| Windows | `vh exec win 'Get-Location'` | A Windows working directory |

`vh exec` starts the guest if needed and waits for SSH. Check that `exitCode` is 0. For a running VM with `ssh: false`, check `sshError`, the address, `sshd`, key permissions and the exact entry in `known_hosts`.

### Transfer a file and bring back the result

If you just tried the Windows guest, follow [Switching guests](#switching-guests) first. With a Linux guest configured as `linux`, run this example from the repository root. Choose unused paths for the guest files and local output.

```powershell
vh status
vh push linux .\README.md /tmp/vh-demo-input.md
vh exec linux 'wc -l < /tmp/vh-demo-input.md > /tmp/vh-demo-lines.txt'
```

Check the `vh exec` result for exit code 0 before pulling. A push can overwrite a guest file. A pull refuses to overwrite an existing host path.

```powershell
vh pull linux /tmp/vh-demo-lines.txt .\line-count.txt
Get-Content .\line-count.txt
```

## Connect an agent

Give your MCP client the absolute paths from `(Get-Command node.exe).Source` and `$vhCli`. Launch Node directly with the script and `mcp` as separate arguments. Use the same Windows account, pass through the normal Windows environment (including `USERPROFILE` and `COMPUTERNAME`) and allow time for a cold boot.

**Codex** · Add this example to the active `config.toml`. Replace the paths. Forward `COMPUTERNAME` so the Hyper-V commands can identify the host. The example sets a 300-second limit per tool call in Codex. Allow time for VM startup, SSH readiness and execution. This does not change the separate `vm_exec` command timeout (120 seconds by default).

```toml
[mcp_servers.virtualhypo]
command = "C:/Program Files/nodejs/node.exe"
args = ["C:/tools/VirtualHypo/src/cli.mjs", "mcp"]
env_vars = ["USERPROFILE", "COMPUTERNAME"]
tool_timeout_sec = 300
```

**Clients that use `mcpServers`** · Merge this entry into your existing MCP configuration.

```json
{
  "mcpServers": {
    "virtualhypo": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/tools/VirtualHypo/src/cli.mjs", "mcp"]
    }
  }
}
```

Open a new session and confirm that five tools appear. Call `vm_control` with `{"action":"status"}` and compare the VM aliases with `vh status`. Check `isError` before reading the JSON in the text response.

| Tested client | Where to register the local server |
| --- | --- |
| Codex, including Codex managed by Orca | Codex TOML section `[mcp_servers.virtualhypo]` with `command` and `args`. Check which profile the launcher loads. |
| Antigravity | Register `mcpServers.virtualhypo` in MCP settings. Headless sessions may require prior tool approval. |
| DSH | Configure its MCP client in the active Cordis configuration and forward the Windows environment. |
| OpenCode | Register a local stdio server in the active MCP configuration. Check tool discovery in a new session. |

These clients have made real tool calls. Configuration and approvals vary by version. Other stdio clients, including Claude Code, have not been verified here.

### Choosing a guest

Add guidance like this to your client's global instructions. The client must load both the instructions and the MCP server. VirtualHypo does not decide where a task belongs.

> Follow my choice of environment when I specify one. Keep edits and trusted local work on the Windows host. Use VirtualHypo with `vm="linux"` for third-party projects, Python dependencies and Docker, or `vm="win"` for MSVC, Win32 and Windows-only software.
>
> Use a fresh directory for each task. Send only the files needed, pull results to a new host path and verify them. Test one guest at a time. If you get `VM_BUSY`, wait or report the blocker. Do not stop another user's VM. Ask before installing dependencies on the host or restoring or deleting a checkpoint.

Match these aliases to your configuration. For unattended container builds, prefer Docker Engine on Linux. Windows Docker Desktop may require an interactive sign-in.

Try these tasks after installing the required tools in the guests:

- “Build the image from this Dockerfile and run its smoke test.”
- “Compile this Win32 program with MSVC and return the compiler log.”
- “Run this script on Linux and Windows in turn and compare the outputs.”

## Reference

`start` starts the VM without waiting for SSH. `exec`, `push`, `pull` and `ssh` start as needed and wait for SSH. Use the aliases from `vms`. Among the tools below, only `status` allows you to omit the VM. Square brackets below mark optional arguments.

| MCP tool | CLI | MCP arguments |
| --- | --- | --- |
| `vm_control` | `vh status [vm]`, `vh start vm`, `vh stop vm`, `vh restart vm`, `vh keep_alive vm minutes` | `action`, `vm` (optional for `status`), positive `minutes` for `keep_alive` |
| `vm_exec` | `vh exec vm command [--cwd path] [--env json] [--timeout seconds]` | `vm`, `command`, optional `cwd`, `env` (string values), `timeout` |
| `vm_push` | `vh push vm from to` | `vm`, host `from`, guest `to` |
| `vm_pull` | `vh pull vm from to` | `vm`, guest `from`, host `to` |
| `vm_snapshot` | `vh snap vm list` or `vh snap vm action name` | `vm`, `action` (`list`, `create`, `restore`, `delete`), exact unique `name` for changes |

- `vh ssh linux` opens an interactive SSH session and holds a task lease. `vh mcp` starts a stdio server. Both are CLI-only entry points.
- `exec` runs noninteractively in Bash or Windows PowerShell 5.1. For example, `vh exec linux 'npm test' --cwd /tmp/project --timeout 300`. The default command timeout is 120 seconds, separate from SSH readiness. Use a JSON object for `--env` and preserve its double quotes when passing it through your shell.
- Check `exitCode`, `stdout`, `stderr`, `durationMs`, `timedOut` and `truncated`. A nonzero guest exit is a result, so the CLI can still succeed. Output is limited to 64 KiB combined. Write large results to a file and pull it. If `remoteEnd` is `unknown`, the command may still be running and automatic shutdown is paused. Investigate before retrying.
- Push merges directory contents and skips `.git`, `node_modules` and `.ssh`. Review other files, including `.env`, before sending. Pull to a new path. Use absolute guest paths (drive-qualified on Windows) and preferably absolute host paths in MCP. Transfer ordinary files and directories only. Avoid links, roots, home directories themselves, `..` and `.ssh`. Unix executable modes may need to be set in the guest.
- `vh snap linux list` lists checkpoints. `vh snap linux create before-build` creates one. Only checkpoints with no children can be deleted. **Restoring stops a running guest and discards later changes.** It may restore an ancestor and does not create a safety copy. Keep [independent backups](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/checkpoints) and confirm the returned power state.

## Troubleshooting

### Switching guests

Multiple tasks can share a VM. If another configured VM is neither Off nor Saved, starting or resuming a guest or restoring a checkpoint returns `VM_BUSY`. VirtualHypo never stops the other VM to make room. Pull results first. Before an explicit stop, verify ownership, `activeTasks`, `keepAliveUntil` and human sessions, then check for Off before switching.

### Idle shutdown

The default is 15 minutes after startup or the last task. Set `idleShutdownMinutes` to 0 to disable it. Only a confirmed boot from Off by VirtualHypo qualifies. Manually started and resumed Saved guests are not claimed. A temporary timer rechecks the boot, leases, keep-alive and logins. Check `managed`, `paused` and `warning`. For `TIMER_START`, check the task result first. A later non-query operation can restart the timer.

### Human sessions

`vh keep_alive linux 60` defers idle shutdown for one hour without starting the VM. External SSH may go undetected. Use `vh ssh` or keep-alive for long sessions. Windows desktop detection requires guest administrator rights. Disconnected desktops can still count as signed in. Sign out when finished. Uncertain checks defer idle shutdown. Active leases block stop, restart and restore. Login and keep-alive checks protect automatic shutdown only.

### Trust boundary

MCP grants real host-side file access and VM management. Guest commands inherit the SSH user's rights, including any administrator privileges. Review tool approvals and use least privilege. Restrict networking and shared resources yourself. VM isolation cannot protect secrets you send to a guest or make returned artifacts safe to run.

## Tests and license

Run `npm.cmd test` on Windows with WSL2, a default Linux distribution providing Bash and GNU tools, standard `/mnt/<drive>` mounts, and local WMI process creation. Tests use local shells with simulated Hyper-V and SSH. No configured VM is needed.

Copyright 2026 Echo-aloha. Licensed under the [Apache License 2.0](LICENSE).
