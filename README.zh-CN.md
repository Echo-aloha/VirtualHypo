# VirtualHypo V3.0.4 — 安全、可靠性与所有者控制更新

[English](README.md) · [基础环境](PREREQUISITES.md) · [AI 辅助部署](AI_DEPLOYMENT.md) · [发行说明](RELEASE_NOTES.md)

VirtualHypo 是面向 AI Agent 的虚拟化开发与软件测试基础设施。Agent 通过本地 CLI 或 MCP 提交离线项目。平台控制器在隔离的 Hyper-V 工作区中执行任务，控制文件交换，返回指定工件并记录清场结果。客户端核验工件后确认交付。系统通过可信恢复机制核对会话交接条件。

**V3.0.4 为个人离线开发的公开源码维护版。** 本次从公开 V3.0.2 直接升级，包含本地控制面板、四项缺陷修复和 Linux 空闲停机状态修正。项目自有源码及文档采用 [Apache-2.0](LICENSE)。

所有者可在 [PowerShell 7 与 WPF 面板](owner/README.md)中设置开发目录、排除敏感资源和关闭双平台业务。Linux Controller 在无待结会话时也会记录经核实的关机状态。只有确认清场和停机后，所有者才能重新开启按需使用。

[V3.0.4 维护总结](docs/maintenance/V304-SUMMARY.md) · [V3.0.3 功能](docs/maintenance/V303-SUMMARY.md) · [未验证事项](docs/maintenance/BACKLOG.md) · [DEP-01](docs/maintenance/DEP-01-SUMMARY.md)

开启前请确认开发范围与相对排除项。仅提交任务必要文件。关闭会取消活动任务，未交付工件可能过期。见[输入边界](SECURITY.md#project-input-boundary-l-01)。

## 部署前须知

项目采用 **AI 辅助部署（AI-Assisted Deployment）**。请先准备[宿主环境、来宾介质与工具链](PREREQUISITES.md)，再让 Codex 等具备本地工程能力的 AI Agent 按[部署指南](AI_DEPLOYMENT.md)完成只读评估。空白站点在证据不足时必须停止。不得伪造历史记录、绕过校验或降低安全设置。

首次独立可信部署尚未完成验收，详见[部署边界](docs/GAPS.md)。

## 三个角色

| 角色 | 工作范围 |
| --- | --- |
| [Client · Perf1](client/README.md) | 校验输入、限定项目文件、按平台路由，凭原任务标识取回工件。 |
| [Windows · WR](windows/README.md) | 核验发行文件、使用 Harness 与来宾服务、管理受保护工作卷、归档及移交。支持 CMD、Python、Node.js、.NET、C、C++，PowerShell 受来宾策略限制。 |
| [Linux · Perf2](linux/README.md) | 独立通道和两套不同的 Adapter，核对登记与来宾账本，在离线环境执行 Python、Node.js、Bash、C、C++ 和 Make。 |

[宿主公共源码](common/README.md)按角色选择。两端使用独立 R1、服务身份和恢复记录。完成合法登记后，先用一个输入文件、一个确定输出的小任务验证提交、执行、结果、清场和释放。参考 [MCP 示例](docs/ACCEPTANCE.md)。观察超时不能自动重提。

## 使用边界

使用者须自备合法系统镜像、虚拟化基础设施、离线工具链和可操作本地工程的 AI Agent。本项目采用专业人员监督的 AI 辅助部署模式。涉及管理员权限、磁盘、身份和授权的变更须先明确边界并获得所有者统一批准。离线和受控传输能降低风险，仍需防范虚拟机逃逸、宿主失陷及实现缺陷。将所有来宾输出视为不可信数据，不接收生产任务。

第三方新装、完整独立编译、部分实机恢复、来宾最终状态及异机灾备仍未独立验收。[版本清单](VERSION_MANIFEST.json)与[发行说明](RELEASE_NOTES.md)列明详细限制。后续修复走独立分支并发布新版本，参见[维护规则](SOURCE_GOVERNANCE.md)与[安全审查](SECURITY.md)。项目自有源码和文档采用 [Apache-2.0](LICENSE)。请同时阅读[许可证说明](LICENSING.md)和[第三方声明](THIRD_PARTY_NOTICES.md)。
