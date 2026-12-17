# V3.0.6 维护总结

2026-12-16 · 既有站点 V3.0.6 维护里程碑记录（随 [V3.0.7](V307-SUMMARY.md) 公开源码发行） · 个人离线开发，生产派单关闭

## 修复与部署

- 三角色统一 MCP Server instructions，补充 review_environment_status、windows_harness_session、submit_review、get_review_result、cancel_review、project_storage 的使用说明。Linux 冷态可直接按需提交。Windows 先备齐输入，再 prepare，就绪后提交。查询状态不会主动唤醒节点。
- Windows 本地路径只统一盘符大小写。目录和文件名、工作区根、白名单与项目捕获边界保持原校验。
- Windows 归档回读按 DACL 保护状态、SID、掩码、ACE 类型与标志严格核验，仅接受已证实等价的 AutoInherited 差异。保留所有者及可信写入约束。真实 Windows 合成文件 ACL 测试与归档中断、续办协议测试分开记录。
- VH 自身开发、修复与回归不得投递给 VH。故障时从独立宿主验证并按授权直接离线维护，历史事务另行可信交接。普通项目不得擅自回退宿主。仅获准的最小正常实机验收通过正式业务入口执行。
- 保留已部署的通用 ACL 修复。既有站点完成更新并复用运行盘。历史事故原盘继续隔离保全，原裁决 INDETERMINATE、清场 UNKNOWN、G3 UNRESOLVED。见[快照来源](../../SOURCE_PROVENANCE.md)。

## 实机结果与所有者裁定

四个独立新会话均完成 Linux 和 Windows 各一次真实 Python 任务。八件结果均为 5050，退出码 0，清场 CONFIRMED，交付 RELEASED，工件摘要一致。严格串行 2/4 通过，所有者接受另外两端的偏差。未改写原验收结果。

| 客户端 | 业务 | 严格串行 | 观察 |
| --- | --- | --- | --- |
| Antigravity | 2/2 | 通过 | 小写盘符可用，等待节点退出 |
| DeepSeek Harness | 2/2 | 偏差已接受 | 提前约 94 秒准备 Windows，主动 release |
| OpenCode Desktop | 2/2 | 偏差已接受 | 提前约 95 秒准备 Windows，固定等待较长，退役后尝试 release |
| Codex Desktop | 2/2 | 通过 | Linux 冷态直接提交，确认停止后准备 Windows |

DeepSeek 临时项目授权记录仅指向已清理项目。批准者未知，现有证据未显示父目录或正式配置发生持久扩权。OpenCode Windows 的上传编号依据持久会话强制绑定核对，未单独截取该次提交回包。未重复实机验收或故障注入。

两端已退役，原有开关及白名单恢复。继续执行严格节点串行和 90 秒空闲策略。双节点在线可行性仅进入[后续评估](BACKLOG.md)。
