# VirtualHypo V3.0.7 — 直接提交与跨平台交接

[English](README.md) · [基础环境](PREREQUISITES.md) · [AI 辅助部署](AI_DEPLOYMENT.md) · [发行说明](RELEASE_NOTES.md)

VirtualHypo 是面向个人离线开发场景的 AI Agent 虚拟化代码测试与隔离执行基础设施。与直接在宿主机、WSL 或共享容器中执行代码不同，Agent 通过本地 CLI 或 Model Context Protocol（MCP）提交受限的离线项目，由平台专属控制器在无外网、隔离的 Hyper-V 来宾环境中执行任务、受控交换文件、回传声明工件并记录清场回执；客户端在核验工件摘要与清场结果后才确认交付，并通过可信恢复边界保护跨会话切换。

**V3.0.7 为面向个人离线开发的公开源码发行版。** 生产派单保持关闭。项目自有源码与文档采用 [Apache-2.0](LICENSE) 许可。

## 架构与核心机制

- **Windows 宿主与 Hyper-V 环境要求**：需要支持 Hyper-V 的 Windows 宿主、PowerShell 7、Node.js、.NET / Framework 编译工具，以及由使用者自备合法的 Windows 与 Ubuntu 来宾镜像。详见[基础环境清单](PREREQUISITES.md)。
- **Linux 与 Windows 双节点架构**：Linux（`Perf2`）与 Windows（`WR`）采用独立控制器、独立原生 R1 管道桥接、独立服务身份与独立账本/恢复记录，不设共享中介进程。通用离线任务优先使用 Linux（Python、Node.js、Bash、C、C++、Make），Windows 专属任务使用 Windows（Python、Node.js、.NET、C、C++、CMD 及受策略约束的 PowerShell）。
- **MCP 接入与四端控制面板**：三角色 MCP 与四端桌面客户端共用一套调用规范。每个 Harness 在单一面板内管理本端 Linux/Windows 局部接入：Antigravity 使用侧栏面板，DeepSeek Harness 使用 Cordis 页面，OpenCode Desktop 使用 GUI 面板，Codex Desktop 使用会话内联 MCP Apps 卡片。详见[面板构建输入](verification/harness-panel/README.md)。
- **WPF 总控与 Harness 局部权限关系**：需管理员提权的 [PowerShell 7 + WPF 总控面板](owner/README.md) 管理全局总开关、共享开发根目录及全局相对排除项。全局关闭与全局排除规则始终优先。各 Harness 面板仅管理本端 Linux/Windows 独立开关及位于总控范围内的子目录白名单（清空最后一项白名单需显式确认）。普通会话无法自行扩权、放宽边界或绕过总控；关闭总控会取消在途任务并可能使未交付工件过期，局部暂停则保留在途任务。
- **自动唤醒、执行、清场与工件交付**：双平台均支持冷态直接 `submit_review`（Windows 按需自动准备会话），按原 `jobId` 使用有界等待 `get_review_result`（`waitMs` 范围 0–60000 ms，默认 0，建议 30000）收集结果并在核对清场回执与 SHA-256 摘要后确认 `RELEASED` 交付。超时或接纳结果未知时绝不自动重投；纯状态查询不唤醒节点、不续期业务空闲计时。
- **双节点协调（`Gate.exe`）、资源准入与串行回退**：按需启动、非提权的 [`Gate.exe`](common/handoff/Gate.cs) 通过短时独占文件锁与分平台占用记录强制跨平台业务严格串行。前一任务完成清场与交付后可直接提交下一平台；宿主资源充足时允许双节点同时在线但禁止并行业务，资源不足时自动回退至完全串行。90 秒自然空闲退役、运行盘身份校验与可信恢复保护均保持有效。
- **VH 自身维护隔离**：VirtualHypo 自身的开发、调试、回归与离线修复必须在独立宿主环境进行，禁止向 VH-Linux 或 VH-Windows 提交自身维护任务；普通项目在隔离环境受限时不得擅自回退宿主执行。

## 三个角色

| 角色 | 工作范围 |
| --- | --- |
| [Client · Perf1](client/README.md) | 校验工作区根目录、敏感祖先、排除项、链接/重解析点与文件身份；凭唯一幂等键单次提交，并按原 `jobId` 取回核验。 |
| [Windows · WR](windows/README.md) | 核验发行文件、使用 Windows Harness DPAPI 凭据与来宾服务、管理受保护工作卷、归档证据并核查交接条件。 |
| [Linux · Perf2](linux/README.md) | 独立通道与两套不同的 Adapter 布局，核对可信登记与来宾账本，在离线环境执行受限任务。 |

[宿主公共源码](common/README.md)按角色选择，两端保持独立 R1、服务身份与恢复记录。

## 源码构建、装配与可部署程度说明

本项目采用 **AI 辅助部署（AI-Assisted Deployment）**，**不支持开箱即用、一键安装或任意环境直接部署**。公开仓库仅分发脱敏源码、角色索引、`.in` 绑定模板、离线装配工具、总控面板源码、`Gate.cs` 及前端构建源码，不包含系统镜像、预编译二进制、npm 依赖包、凭据或站点配置。

1. 请先在独立、一次性的离线构建环境中阅读[基础环境](PREREQUISITES.md)、[AI 辅助部署指南](AI_DEPLOYMENT.md)、[装配场景](assembly/README.md)、[绑定规范](docs/BINDINGS.md)与[构建输入](DEPENDENCIES.md)。
2. 全新第三方机器的首次可信登记、自动初始化与独立部署**尚未完成验证**（规划于 V3.1.0）。空白站点遇到[部署边界](docs/GAPS.md)列明的缺失前置信任证据时必须停止，不得伪造历史记录、绕过校验或降低安全保护。

## V3.0.7 已验证范围与使用限制

在维护者既有个人离线开发站点的真实验收结果（所有者确认通过）：

- **Antigravity、DeepSeek Harness、OpenCode Desktop、Codex Desktop** 四端均完成双平台实际调用，**8/8** 项正常业务任务全部通过（退出码 0、清场确认、工件 SHA-256 一致、交付 `RELEASED`）。
- Windows 冷态直接提交 **4/4** 成功；单平台正常短任务两次业务调用 **8/8** 达到；双向平台交接 **4/4** 成功；未观察到重复业务接纳及跨平台业务并行。

明确保留的验证边界（详见 [V3.0.7 维护总结](docs/maintenance/V307-SUMMARY.md)与[未验证事项](docs/maintenance/BACKLOG.md)）：

- 本轮验收未自然观察到双 VM 同时在线（符合宿主容量不足时的串行回退策略）。
- 双节点实际压力与实机异常故障路径尚未完成全面实机验证。
- OpenCode 最后一次 `waitMs` 参数未独立展开；缺少完整可比的 Token 节省基线；实测耗时受宿主资源、执行顺序及客户端思考等待影响。
- 离线合成测试仅验证指定代码与绑定路径，不等同于真实环境全链路验收。

## 安全边界与许可

将所有来宾输出文本与工件视为不可信数据。VirtualHypo 是面向个人离线开发的工程源码发行版，**并非**已通过生产级安全认证的产品；虚拟机逃逸、宿主失陷与实现缺陷风险依然存在，请勿在其中处理生产业务或真实密钥。

[V3.0.7 维护总结](docs/maintenance/V307-SUMMARY.md) · [未验证事项](docs/maintenance/BACKLOG.md) · [部署边界](docs/GAPS.md) · [验收清单](docs/ACCEPTANCE.md) · [DEP-01](docs/maintenance/DEP-01-SUMMARY.md) · [版本清单](VERSION_MANIFEST.json) · [源码来源](SOURCE_PROVENANCE.md) · [维护规范](SOURCE_GOVERNANCE.md) · [安全审查](SECURITY.md) · [许可说明](LICENSING.md) · [第三方声明](THIRD_PARTY_NOTICES.md)
