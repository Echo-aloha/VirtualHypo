# <img src="assets/brand/virtualhypo.png" width="64" height="64" align="absmiddle" alt="">VirtualHypo

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-24577a)](LICENSE)  [English](README.md)  ·  [v0.1.1 · SSH Result Preservation](CHANGELOG.md)

**让 AI 编程助手按需使用 Hyper-V 上的 Linux 和 Windows 虚拟机。**

源码留在 Windows 宿主机上，编译和测试放到虚拟机里，最后只取回需要的文件。你可以在 PowerShell 里用 CLI 操作，也可以让编程助手通过五个 MCP 工具完成同样的任务。

> “给这个 Python 项目单独装好依赖，跑完测试，把报告放回当前目录。保持我电脑上的 Python 环境不变。”

配置好[环境选择指令](#环境选择)后，助手可以为这项任务选择 Linux。VirtualHypo 会按需开机，通过 OpenSSH 传文件、执行命令，默认空闲 15 分钟后检查能否自动关机。需要用 MSVC 编译或调用 Win32 API 时，助手可以选择 Windows 虚拟机。

只需提前准备一台可用的虚拟机即可开始。虚拟机内无需安装专用代理，宿主机上无需常驻 VirtualHypo 服务。

[安装与配置](#安装与配置) · [第一个任务](#第一个任务) · [接入编程助手](#接入编程助手) · [命令速查](#命令速查) · [命令结果](#命令结果) · [常见问题](#常见问题)

```mermaid
flowchart TB
  A[AI 编程助手] -->|MCP stdio| V
  U[PowerShell 用户] -->|CLI| V
  subgraph H[Windows 宿主机]
    V[VirtualHypo] -->|电源与检查点| P[Hyper-V]
    V -->|推送、执行、拉取| S[OpenSSH]
  end
  P --> L[Linux 虚拟机]
  P --> W[Windows 虚拟机]
  S <--> L
  S <--> W
```

**同一台虚拟机可以同时执行多个任务。** 如果已有一台配置中的虚拟机正在运行，此时请求启动另一台会收到 `VM_BUSY`。VirtualHypo 不会自动关闭前一台来完成切换。

## 安装与配置

### 1. 准备宿主机并从源码安装

宿主机需要启用 Hyper-V，并具备 Hyper-V PowerShell 模块、Windows PowerShell 5.1、OpenSSH 客户端（`ssh.exe`）、Node.js 和 npm。`package.json` 声明的 Node.js 版本范围为 `>=22.13`，实测版本为 **Node.js 24.22.1**。请使用能管理目标虚拟机的 Windows 账户。自动关机还需要该账户能通过本机 WMI 创建进程。

下载并解压源码包，或用 Git 克隆仓库。将源码放在固定位置，方便 MCP 客户端找到它。在仓库根目录打开 PowerShell，执行以下命令。

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
$vhCli = (Resolve-Path .\src\cli.mjs).Path
function Invoke-VirtualHypo { node $vhCli @args }
Set-Alias -Name vh -Value Invoke-VirtualHypo -Scope Local
```

别名仅在本次会话中有效。新开终端后，可在仓库根目录重新运行最后三行，或直接执行 `node .\src\cli.mjs status`。

### 2. 准备虚拟机

在 Hyper-V 管理器中创建虚拟机、安装操作系统并配置宿主可达的网络。使用稳定的 IP 地址或可解析的主机名，允许宿主访问 SSH，并通过 Hyper-V 集成服务支持正常关机。VirtualHypo 不会安装系统、配置防火墙或准备编译工具链。

| 来宾 | 要求 |
| --- | --- |
| Linux | 开机自启的 OpenSSH 服务端（[Ubuntu 示例](https://ubuntu.com/server/docs/how-to/security/openssh-server/)）、Bash、GNU tar、coreutils 和 findutils。登录检测需要 `who`、可读的 utmp，在 systemd 系统上还需要 `loginctl`。 |
| Windows | 安装 [OpenSSH 服务端](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse)并让 `sshd` 自动启动。Windows PowerShell 5.1 要能使用 `Add-Type`，PATH 中要有 `tar.exe`。 |

给来宾账户准备可写的工作目录。按任务需要在来宾中安装 Git、Python、Docker Engine 或 MSVC。宿主传输使用 npm 的 `tar` 库，宿主的 `tar.exe` 和 WSL2 用于本机测试，日常传输无需这两项。

在宿主机的 PowerShell 中列出虚拟机 ID，再从每台虚拟机的控制台核对 SSH 要使用的 IP 地址或主机名。

```powershell
Get-VM | Select-Object Name, Id, State
```

### 3. 配置 SSH 身份和主机信任

**让虚拟机识别你的登录密钥。** 在宿主机生成专用登录密钥。VirtualHypo 忽略个人 SSH 配置并禁用 SSH 代理，无人值守时密钥必须能免交互使用。按此方案新建密钥时，在两次口令提示处直接按回车。请使用未占用的文件名，限制私钥访问权限，并将私钥保存在所有项目目录之外。

```powershell
$vhHome = Join-Path $HOME '.virtualhypo-next'
New-Item -ItemType Directory -Force -Path $vhHome | Out-Null
$key = Join-Path $vhHome 'guest_ed25519'
ssh-keygen -t ed25519 -f $key
$key.Replace('\','/')
Get-Content "$key.pub"
```

最后两条命令分别输出要写入 `config.json` 的**私钥路径**，以及要安装在虚拟机上的**登录公钥**。私钥文件只保留在宿主机上。

- **Linux** 用户将登录公钥作为单独一行追加到对应账户的 `~/.ssh/authorized_keys`。将 `~/.ssh` 的权限设为 `700`，文件权限设为 `600`。
- **Windows** 用户请参照[微软的公钥和权限说明](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_keymanagement)。管理员账户通常使用 `%ProgramData%\ssh\administrators_authorized_keys`。

**让宿主机识别虚拟机的 SSH 服务。** 通过 Hyper-V 管理器等可信控制台，在虚拟机内执行对应命令。以 Ed25519 为例，用 `ssh-keygen -lf` 查看指纹，再读取主机公钥。若使用其他密钥类型，请选择对应的 `.pub` 文件。

Linux 虚拟机

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
cat /etc/ssh/ssh_host_ed25519_key.pub
```

Windows 虚拟机（PowerShell）

```powershell
$hostPub = "$env:ProgramData\ssh\ssh_host_ed25519_key.pub"
ssh-keygen -lf $hostPub
Get-Content $hostPub
```

在 Windows 宿主机的 `$vhHome` 目录中新建或编辑 `known_hosts`，使用不带 BOM 的 UTF-8 纯文本，文件名无扩展名。每台虚拟机写一行，先填配置中的 SSH 地址，再复制 `cat` 或 `Get-Content` 显示的**主机公钥**前两个字段。请替换示例地址和 Base64 占位符，若密钥类型不同，还要替换 `ssh-ed25519`。保留其他主机已有记录。`SHA256:…` 指纹不能填在公钥位置。

```text
192.0.2.10 ssh-ed25519 <verified-linux-host-key>
192.0.2.11 ssh-ed25519 <verified-windows-host-key>
```

仅在使用非默认端口时，将第一列改为 `[guest.example.org]:2222` 这样的格式。遇到 `SSH_KEY` 时，先核实地址，再从虚拟机控制台重新核对主机公钥，确认后再更新该条目。

### 4. 写入配置

以 UTF-8 创建 `%USERPROFILE%\.virtualhypo-next\config.json`。把示例密钥路径改成上面输出的路径，替换虚构的 GUID、地址和用户名，删除不用的条目。每台虚拟机的 GUID 必须唯一。SSH 端口默认为 22。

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

## 第一个任务

在刚才的宿主机 PowerShell 会话中运行 `vh status`。它会列出已配置的虚拟机，只探测运行中虚拟机的 SSH，不会开机。如果列表为空，请检查配置文件和当前 Windows 用户目录。

**任选一行执行**。若你在配置中更改了 `linux` 或 `win` 别名，请使用对应的新名称。

| 虚拟机 | 命令 | 预期的 `stdout` |
| --- | --- | --- |
| Linux | `vh exec linux 'uname -a'` | Linux 内核信息 |
| Windows | `vh exec win 'Get-Location'` | Windows 工作目录 |

`vh exec` 会按需开机并等待 SSH 就绪。这两个示例应返回 `exitCode: 0` 和预期输出。重试前先核对[命令结果](#命令结果)。如果虚拟机已运行但显示 `ssh: false`，请查看 `sshError`，核对地址、`sshd`、密钥权限及 `known_hosts` 中的对应条目。

### 传入文件并取回结果

如果刚试过 Windows 虚拟机，请先参阅[如何切换虚拟机？](#如何切换虚拟机)。如果已配置别名为 `linux` 的 Linux 虚拟机，可在仓库根目录试用以下命令。请选用未被占用的虚拟机路径和新的本地输出文件。

```powershell
vh status
vh push linux .\README.md /tmp/vh-demo-input.md
vh exec linux 'wc -l < /tmp/vh-demo-input.md > /tmp/vh-demo-lines.txt'
```

确认执行结果中的 `exitCode` 为 0 后，再取回行数。推送可以覆盖虚拟机中的同名文件，拉取会拒绝覆盖宿主机已有的目标。

```powershell
vh pull linux /tmp/vh-demo-lines.txt .\line-count.txt
Get-Content .\line-count.txt
```

## 接入编程助手

使用 `(Get-Command node.exe).Source` 和 `$vhCli` 获取两个绝对路径。让 MCP 客户端直接启动 Node，把脚本路径和 `mcp` 作为两个独立参数。使用同一 Windows 账户，保留常规 Windows 环境变量（含 `USERPROFILE` 和 `COMPUTERNAME`），工具超时应留出冷启动时间。

**Codex** · 在实际生效的 `config.toml` 中加入以下配置并替换路径。转发 `COMPUTERNAME` 供 Hyper-V 命令识别宿主机。示例中的 300 秒是 Codex 等待单次工具调用的时长，应覆盖开机、SSH 就绪和命令执行时间。它不会改变 `vm_exec` 单独计算的命令超时（默认 120 秒）。

```toml
[mcp_servers.virtualhypo]
command = "C:/Program Files/nodejs/node.exe"
args = ["C:/tools/VirtualHypo/src/cli.mjs", "mcp"]
env_vars = ["USERPROFILE", "COMPUTERNAME"]
tool_timeout_sec = 300
```

**支持 `mcpServers` 的客户端** · 将以下条目合并到已有的 MCP 配置中。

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

新开会话，确认能发现五个工具。以 `{"action":"status"}` 调用 `vm_control`，对照 `vh status` 返回的虚拟机别名。使用文本响应中的 JSON 前先检查 `isError`。

| 已验证接入的客户端 | 本地服务登记方式 |
| --- | --- |
| Codex，含 Orca 管理的 Codex | 在 Codex TOML 的 `[mcp_servers.virtualhypo]` 中配置 `command` 和 `args`。确认启动器实际加载的配置。 |
| Antigravity | 在 MCP 设置中登记 `mcpServers.virtualhypo`。无交互会话可能需要事先授权。 |
| DSH | 在生效的 Cordis 配置中设置 MCP 客户端，传递 Windows 环境变量。 |
| OpenCode | 在生效的 MCP 配置中登记本地 stdio 服务，在新会话中核对工具发现结果。 |

以上客户端在 v0.1.0 均有真实工具调用记录。升级后请重新建立每个 MCP 连接，确认 `serverInfo.version` 为 `0.1.1`。配置格式和权限提示随版本而异。包括 Claude Code 在内的其他 stdio 客户端尚未验证。

### 环境选择

可将以下示例加入客户端的全局指令。客户端需要同时加载指令和 MCP 服务，运行环境由助手选择，VirtualHypo 不会自行分派任务。

> 优先使用我指定的环境。编辑文件和可信的本机操作留在 Windows 宿主机上。第三方项目、Python 依赖和 Docker 默认通过 VirtualHypo 使用 `vm="linux"`，MSVC、Win32 和 Windows 专属软件使用 `vm="win"`。
>
> 每个任务使用独立目录，只发送必需文件。将结果拉回宿主机的新路径并核验。跨系统测试依次执行。遇到 `VM_BUSY` 时等待或报告原因，不关闭他人使用中的虚拟机。在宿主机安装依赖、恢复或删除检查点前先征得我的同意。

请根据实际配置替换别名。无人值守的容器构建优先使用 Linux 上的 Docker Engine。Windows 上的 Docker Desktop 可能需要用户登录桌面。

在对应的虚拟机里备好工具后，可以试试这些任务。

- “根据这个 Dockerfile 构建镜像，启动容器并做一次冒烟测试。”
- “用 MSVC 编译这个 Win32 程序，把编译日志带回来。”
- “依次在 Linux 和 Windows 上运行这个脚本，对比两次输出。”

## 命令速查

`start` 请求开机，不等待 SSH。`exec`、`push`、`pull` 和 `ssh` 按需开机并等待 SSH。使用 `vms` 中的别名。下表中只有 `status` 可以省略虚拟机。下表方括号表示可选参数。

| MCP 工具 | CLI | MCP 参数 |
| --- | --- | --- |
| `vm_control` | `vh status [vm]`、`vh start vm`、`vh stop vm`、`vh restart vm`、`vh keep_alive vm minutes` | `action`、`vm`（`status` 可省略），`keep_alive` 还需正数 `minutes` |
| `vm_exec` | `vh exec vm command [--cwd path] [--env json] [--timeout seconds]` | `vm`、`command`，可选 `cwd`、`env`（值为字符串）、`timeout` |
| `vm_push` | `vh push vm from to` | `vm`、宿主 `from`、来宾 `to` |
| `vm_pull` | `vh pull vm from to` | `vm`、来宾 `from`、宿主 `to` |
| `vm_snapshot` | `vh snap vm list` 或 `vh snap vm action name` | `vm`、`action`（`list`、`create`、`restore`、`delete`），变更需精确且唯一的 `name` |

- `vh ssh linux` 打开交互式 SSH 会话并持有任务租约。`vh mcp` 启动 stdio 服务。这两项仅作为 CLI 入口。
- `exec` 使用 Bash 或 Windows PowerShell 5.1 非交互执行。例如 `vh exec linux 'npm test' --cwd /tmp/project --timeout 300`。默认的命令超时为 120 秒，SSH 连接等待时间另计。`--env` 接受 JSON 对象，请确保经终端传递后仍保留双引号。
- 检查 `exitCode`、`stdout`、`stderr`、`durationMs`、`timedOut` 和 `truncated`。来宾命令返回非零退出码时，CLI 本身仍可能成功。两路输出合计最多返回 64 KiB，大结果请写文件后拉取。若 `remoteEnd` 为 `unknown`，命令可能仍在运行，状态保存成功时自动关机已暂停。请先核实再决定是否重试。
- 推送会合并目录内容，跳过 `.git`、`node_modules` 和 `.ssh`。发送前自行检查 `.env` 等其他文件。拉取要指定新路径。来宾使用绝对路径，Windows 需带盘符，MCP 中的宿主路径也建议写全。仅传普通文件和目录，避开链接、根目录、主目录本身、`..` 和 `.ssh`。Unix 可执行权限可能需要在来宾中重新设置。
- `vh snap linux list` 列出检查点，`vh snap linux create before-build` 创建检查点。仅允许删除没有子检查点的节点。**恢复会先关闭运行中的虚拟机，丢弃检查点之后的更改。** 可以恢复祖先节点，操作前不会自动备份。请保留[独立备份](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/checkpoints)，恢复后核对返回的电源状态。

### 命令结果

**分两层检查结果。** CLI 进程码为 0，或 MCP 没有返回 `isError: true` 时，来宾命令仍可能失败。MCP 先检查 `isError`，再解析 `content[0].text` 中的 JSON。读取 `exitCode`、`timedOut`、`truncated` 和 `remoteEnd`，并核对预期输出或文件。仅凭 stderr 有文字无法判定失败。

| 情况 | 如何处理 |
| --- | --- |
| 就绪探测返回 `SSH_KEY` | 业务命令尚未发出。通过可信控制台核实地址和主机密钥。 |
| 执行阶段返回 `exitCode: 255` 和 `remoteEnd: "unknown"` | 即使出现 `Host key verification failed.`，也无法仅凭文字区分 SSH 连接错误和程序自己的输出。两路输出在共享限额内保留，状态保存成功时暂停自动关机。 |
| 命令执行超时或退出码为 null | 按远端结束未知处理。关闭本地 SSH 进程无法证明来宾上的工作已经停止。 |

**结果不明时禁止自动重试。** 先核对主机身份、运行中的进程及可能变更的文件。探测和执行使用不同的 SSH 连接。升级到 v0.1.1 后，原先只检查 `SSH_KEY`、CLI 进程码或 MCP `isError` 的集成，还要处理 255 和 `remoteEnd`。

**状态保存失败时，保留错误正文。** CLI 退出码为 1，JSON 写入 stderr。MCP 错误正文为 JSON。读取 `code`、`message` 及可选的 `details`。

- `phase: register` 且 `localSubmission: NOT_SENT` 表示本次任务未提交，但可能已经开机，请检查 `actions`。若为 `phase: finish`，查看 `result` 中的命令原结果或 `businessError` 中的原错误。文件传输也可能已经完成。不要因外层错误直接重试。
- `state: UNCONFIRMED` 表示状态写入未确认。SSH 退出码反映本次调用，本地提交不能证明远端收妥或执行完毕。独立核对来宾进程和产物，保留原有暂停，不用临时文件覆盖主状态。
- 托管启动中，任务登记后失联且收尾未确认时会暂停自动关机。只读查询可能同时显示 `activeTasks: 0`、`managed: false` 和 `pausePending: true`，表示新暂停尚待后续写入。空闲时间缺失或非法、保活时间非法也会阻止自动关机。显式关机前先核实工作已结束，切换版本前排空旧客户端和计时器。

### Windows PowerShell 多行脚本

把检查、拒绝分支和动作作为一个 `command` 提交。VirtualHypo 收完脚本后，由 Windows PowerShell 5.1 以 `$ErrorActionPreference = 'Stop'` 整块执行。逐条将独立语句送入嵌套的 `pwsh -Command -` 时，检查抛错后仍可能继续执行，最终返回 0。每个外部程序结束后应立即核验 `$LASTEXITCODE`，下一个外部程序可能改写它。显式使用 `Write-Error -ErrorAction Continue` 时，脚本块也可能返回 0。

下例使用安装步骤中设置的 `$vhCli`，默认拒绝动作，预期结果含 `CHECK_FAILED` 且宿主脚本抛错。将 `$approved` 改为 `$true` 可以验证无副作用的成功分支。

```powershell
# 示例在拒绝时停止。将整个字符串作为一个参数传给 Node 入口。
$script = @'
$approved = $false
if (-not $approved) { throw 'CHECK_FAILED' }
cmd.exe /d /c exit 0
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
'ACTION_COMPLETED'
'@
$json = node $vhCli exec win $script
if ($LASTEXITCODE -ne 0) { throw 'VH 调用失败' }
$r = $json | ConvertFrom-Json -ErrorAction Stop
if ($r.exitCode -ne 0 -or $r.timedOut -or $r.truncated -or $r.remoteEnd -eq 'unknown' -or
    $r.stdout.Trim() -ne 'ACTION_COMPLETED') { throw '未确认完成，请先核实结果' }
```

## 常见问题

### 如何切换虚拟机？

同机可并发。如果另一台已登记的虚拟机不处于 Off 或 Saved，启动、从 Saved 恢复运行或恢复检查点会返回 `VM_BUSY`。VirtualHypo 不会为此自动关掉另一台。先取回结果，显式关机前确认启动归属、`activeTasks`、`keepAliveUntil` 和人工登录情况，关机后回查 Off 再切换。

### 为什么没有自动关机？

默认在启动或最后一个任务结束后空闲 15 分钟回收，`idleShutdownMinutes` 设为 0 可关闭。仅回收能确认由 VirtualHypo 从 Off 启动且仍属同次启动的机器。手动开机、从 Saved 恢复运行都不会被接管。临时计时进程会复核启动身份、租约、保活和登录。查看 `managed`、`paused` 和 `warning`。遇到 `TIMER_START` 先核对任务结果，后续非查询操作可以重启计时器。

### 如何临时接手？

`vh keep_alive linux 60` 从现在起保活一小时，不会开机。外部 SSH 可能漏检，长会话请用 `vh ssh` 或提前保活。Windows 桌面检测需要来宾管理员权限，断开的桌面可能仍算已登录，用完请注销。检测不确定时延后自动关机。有任务租约时拒绝停机、重启和恢复。登录和保活检查只保护自动关机。

### 助手能做什么？

MCP 工具可以访问宿主文件和管理虚拟机，来宾命令继承 SSH 账户的实际权限，包括管理员权限。请审慎授权并使用最小权限，自行限制网络和共享资源。虚拟机隔离无法保护你主动传入的秘密，也不能保证取回的程序可以安全运行。

## 测试与许可证

在 Windows 上运行 `npm.cmd test`。需要 WSL2、提供 Bash 和 GNU 工具的默认 Linux 发行版、标准 `/mnt/<drive>` 挂载以及本机 WMI 进程创建能力。测试调用本机 Shell，模拟 Hyper-V 和 SSH，无需配置真实虚拟机。

版权所有 © 2026 Echo-aloha。按 [Apache License 2.0](LICENSE) 授权。
