# 3.0.3 控制回归

check.mjs 在一次性离线 Linux Node 24 项目根目录执行。按角色提供 linux/src、client/src、windows/src 的 image 模块及依赖。Linux 与 Windows 的 test/b1-fixture.mjs 取自各自 base。Status.mjs 取自 owner。只在测试装配中把 Program Files 字面量绑定为点目录，其余绑定采用虚构值。脚本在 VH_BUILD 下建立 B1-verify，使用测试任务库与合成通信对端。真实连接、重启和授权转换仍须实装验证。

HostUI.ps1 是普通用户离线测试，需获得宿主测试授权。在 V303-Control 下的全新 ui-* 私有测试目录中放入该文件、Control.ps1、Panel.xaml 和 Events.ps1。后者取自 Panel.ps1 的两行 Add-Type 开始，止于 timer.Start() 调用之前，不包含正式初始化入口。先运行一次再从第二个普通 PowerShell 7.5 以上 STA 进程运行 -Reopen。它只在测试脚本作用域模拟所有者目录和停机证据。禁止对正式控制目录执行。

## Linux 空服务接管

在一次性、离线的 Node 24 项目根目录放置 idle-off.mjs 与原 owner/Status.mjs。在 base 和 image 两个子目录分别准备 linux/base/src 与 linux/image/Controller/src 的下列模块，保留 .mjs 扩展名。两处 prior.mjs 均取自冻结 v3.0.3 各自的 dev-service.mjs.in。仅在测试副本内把 GUID、HEX 和路径类占位符分别绑定为虚构 v4 UUID、64 位十六进制串和 Synthetic，再去掉 .in。

    c1-controller d-transport task-store service-storage project-store project-model
    task-schema task-model request service-config dev-demand dev-policy e-profile
    local-protocol scheduler recovery-manager service-core dev-service prior

运行 node idle-off.mjs 并收集 proof.json。测试从两份实际源码提取 Controller 的请求、启动和空闲逻辑，使用临时 SQLite、原调度器、接管与检查点事务、进程内服务协议及面板读取器。外部电源、SCM、身份和启动配置为测试替身。仅使用已核实的源码，不接入现役数据。该回归不代替实装后的直接 SCM 验证。
