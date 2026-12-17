# VirtualHypo

## 3.0.7 · 2026-12-17 · Public Source Release

- 双平台冷态直接提交（Windows 自动准备会话）。MCP 初始化轻量自检，取件支持有界等待（`waitMs` 0–60000 ms，默认 0，建议 30000），纯状态观察不唤醒节点且不延长业务空闲计时。
- 新增按需、非提权 `Gate.exe` 协调机制：通过短时独占锁与分平台占用记录强制跨平台业务互斥；清场与交付确认后可直接提交下一平台，宿主容量允许时可同时在线，容量不足时自动回退至完全串行。保留 90 秒自然回收、原盘复用及可信恢复。
- 修正容量等待与 WPF 停止判定、短锁竞争、协调异常与运行盘恢复隔离、授权 Linux 人工维护启动、历史上传归档与当前未结业务区分及 Hyper-V 单 ID 查询兼容性。
- 涵盖自公开 V3.0.4 以来的 V3.0.5（四端统一 Harness 控制面板）、V3.0.6（MCP 冷态指引、Windows 盘符兼容、受保护 DACL 语义核验与 VH 自身维护隔离）与 V3.0.7 全部源码变化。
- 既有站点四端 8/8 业务通过，4/4 Windows 冷态直提、4/4 双向交接成功。[维护总结](docs/maintenance/V307-SUMMARY.md)区分已验证结果与未覆盖边界。

# Changes

## 3.0.6 — Harness Guidance and Windows Recovery (included in public 3.0.7)

- Document cold starts in MCP initialization and six tools. Normalize Windows drive letters while retaining exact path checks.
- Verify protected archive permissions by explicit ACEs, accepting only the equivalent AutoInherited control bit. Keep VH maintenance independent of both nodes.
- All eight jobs passed. The owner accepted two sequencing deviations. See [acceptance](docs/maintenance/V306-SUMMARY.md).

## 3.0.5 — Unified Harness Panel (included in public 3.0.7)

- Manage local platform access and subdirectories in a single panel per harness. Confirm before restoring inherited scope.
- Preserve in-flight work on local pause and enforce Windows session and cancellation ownership.
- Hide the elevated PowerShell console when opening the owner panel. See [verification scope](docs/maintenance/V305-SUMMARY.md).

## 3.0.4 — Security, Reliability and Owner Control Update (Public Source Release)

- Persist confirmed OFF after Linux Controller takeover when there is no pending session. Preserve the existing observation and retirement checks.
- Add a [targeted regression](verification/control/README.md) for both Linux Controller selections. Record the [direct service retest](docs/maintenance/V304-SUMMARY.md).
- Publicly ship V3.0.3 and V3.0.4 milestones together on top of public V3.0.2.

## 3.0.3 — Security, Reliability and Compatibility Update (included in public 3.0.4)

- Add the native owner panel, shared capture policy and global stop control. Preserve on-demand use and trusted recovery.
- Fix L-01, M-02, L-02 and L-03 and the three field compatibility increments. See [release notes](RELEASE_NOTES.md).
- Record 8 successful runs, 3 confirmed cancellations and 1 expected compilation rejection across 12 live jobs.

## 3.0.2 — Security Maintenance and Development Governance Update

- Register the accepted DEP-01 installation and document the owner-initiated shutdown, trusted settlement and two later automatic shutdowns.
- Separate development rights, release approval and runtime enforcement. Require temporary isolation through cutover and evidence proportionate to the actual change.
- Keep runtime source, dependency locks and deployment limits unchanged. See [release notes](RELEASE_NOTES.md).

## 3.0.1 — Initial Open Source Release

- Publish the first GitHub source release under Apache-2.0 with role-specific source, dependency inventory, the recovered seed ISO utility and AI-assisted assessment guides.
- Update the MCP SDK transitive dependency cross-spawn from 7.0.6 to 7.1.2 for DEP-01. All other locked dependency records are unchanged.
- Document the unresolved L-01 capture restriction and first-site enrollment limits. V3.0.1 has not been deployed, independently compiled or fully tested on a live system.

## 3.0.0 — Internal baseline

- Freeze the Windows WR, Linux Perf2 and Client Perf1 source lines with distinct host bridges, Linux adapters, guest ledger checks and Windows recovery handoff verification.
- Retain the author's daily-use and historical acceptance records as evidence for V3.0.0 only.

See [release notes](RELEASE_NOTES.md) for the verification boundary.
