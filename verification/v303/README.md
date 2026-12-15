# 3.0.3 候选验证

以下文件只用于独立离线测试。输入、临时目录和站点绑定均使用虚构数据。不要把验证文件送入实装目录。

- 将各角色 image 的 project-client、project-model、request、task-model、e-profile 五个模块按角色放入 windows、linux、client 子目录。对 .in 用合成 GUID 和测试机已核实的 PowerShell 路径完成测试装配，文件名去掉 .in。capture.mjs 用 Node 24 验证分块及读取前拒绝。测试与旧版比较时，measure.mjs 在 Windows 使用 prior 和 current 下两套同结构目录。
- Windows 将受测 Guest 的 VirtualHypo.Windows.csproj、全部对应 .cs 及 native/C1Channel.cs 按原结构放入一次性项目。保留原 WindowsGuestBoot.Tests.csproj 和已用虚构 SID 装配的 WindowsPackageTests.cs，测试入口选本目录 Review.cs、CleanupCases.cs、CompilerCases.cs。目标为 net10.0 Release x64。需要当前任务的 PATH 含现有 Hostx64/x64 工具。不得启动服务。checks.txt 记录测试与本次编译的程序集摘要。完整宿主套件另需具有 128 MiB 以上余量的受控磁盘。
- 容量相关的 20 项 Node 用例沿用 windows/base/test/windows-transfer-diagnostics.test.mjs。先在真实卷核实，再在空间受限的隔离测试进程用 wire-small-volume.mjs 单独替代 statfs 可用块数。脚本放到一次性项目根，保留 test 与 src 相对结构。该结果只能说明具备容量时的分支行为。
