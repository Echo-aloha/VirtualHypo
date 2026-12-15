# VirtualHypo 3.0.4 控制回归

check.mjs 在一次性离线 Linux Node 24 项目根目录执行。按角色提供 linux/src、client/src、windows/src 的 image 模块及依赖。Linux 与 Windows 的 test/b1-fixture.mjs 取自各自 base。Status.mjs 取自 owner。只在测试装配中把 Program Files 字面量绑定为点目录，其余绑定采用虚构值。脚本在 VH_BUILD 下建立 B1-verify，使用测试任务库与合成通信对端。真实连接、重启和授权转换仍须实装验证。

HostUI.ps1 是普通用户离线测试，需获得宿主测试授权。在 V303-Control 下的全新 ui-* 私有测试目录中放入该文件、Control.ps1、Panel.xaml 和 Events.ps1。后者取自 Panel.ps1 的两行 Add-Type 开始，止于 timer.Start() 调用之前，不包含正式初始化入口。先运行一次再从第二个普通 PowerShell 7.5 以上 STA 进程运行 -Reopen。它只在测试脚本作用域模拟所有者目录和停机证据。禁止对正式控制目录执行。

## Linux 空服务接管

在一次性、离线的 Node 24 项目根目录放置 idle-off.mjs 与原 owner/Status.mjs。在 base 和 image 两个子目录分别准备 linux/base/src 与 linux/image/Controller/src 的下列模块，保留 .mjs 扩展名。两个 prior.mjs 是各自的历史对照模块，按下文复原。仅在测试副本内把 GUID、HEX 和路径类占位符分别绑定为虚构 v4 UUID、64 位十六进制串和 Synthetic，再去掉 .in。

    c1-controller d-transport task-store service-storage project-store project-model
    task-schema task-model request service-config dev-demand dev-policy e-profile
    local-protocol er-lifecycle scheduler recovery-manager service-core dev-service prior

运行 node idle-off.mjs 并收集 proof.json。测试从两份实际源码提取 Controller 的请求、启动和空闲逻辑，使用临时 SQLite、原调度器、接管与检查点事务、进程内服务协议及面板读取器。外部电源、SCM、身份和启动配置为测试替身。仅使用已核实的源码，不接入现役数据。该回归不代替实装后的直接 SCM 验证。

### 公开源码中的历史对照输入

公开仓库没有单独的 v3.0.3 标签。V304-OBS-01 已补入 er-lifecycle，两个目录都需要这个模块。每个目录共 20 个 .mjs 文件，其中 19 个来自本版，另一个是对照用的 prior.mjs。

1. 在仓库外建立一次性空目录。把本版 linux/base/src/dev-service.mjs.in 与 linux/image/Controller/src/dev-service.mjs.in 两个模板按原相对路径复制进去，保留 LF 换行。
2. 将下方差异另存为该临时目录根部的 prior.patch，保留行首空格和结尾换行。在临时目录执行 git apply --check prior.patch，通过后执行 git apply prior.patch。仅对这两份副本应用，不能用于运行目录。
3. 将复原的两个模板按各自角色使用相同的虚构绑定，作为 base/prior.mjs 和 image/prior.mjs。正式受测的 dev-service.mjs 仍从未修改的本版模板生成。保留原 owner/Status.mjs 作为测试根目录下的 Status.mjs。使用一次性目录运行，预期结果为 22 项通过。

```diff
diff --git a/linux/base/src/dev-service.mjs.in b/linux/base/src/dev-service.mjs.in
--- a/linux/base/src/dev-service.mjs.in
+++ b/linux/base/src/dev-service.mjs.in
@@ -202,3 +202,3 @@ export function openDevelopment(role){
   },500).unref();
-  function recordOff(state){
+  function finishOff(state){
     need(state==='OFF'&&!projects.busy(),'SESSION_BUSY','EVIDENCE');
@@ -206,5 +206,2 @@ export function openDevelopment(role){
     store.observeLinux({power:'OFF',agentHealth:'UNKNOWN',offline:true,capacity:true,exclusive:true});
-  }
-  function finishOff(state){
-    recordOff(state);
     audit({event:'SESSION_OFF',...projects.endSession(state)});
@@ -217,8 +214,5 @@ export function openDevelopment(role){
     if(!guestBoot){
-      const idleView=()=>{
-        if(stopping||idleExiting||![null,'ADMIN_PAUSED'].includes(admissionBlock())||projects.busy())return null;
-        const view=store.inspect();
-        return idleCandidate(view,rpc.status(),performance.now()-lastClient,interval)?view:null;
-      };
-      if(!idleView())return;
+      const eligible=()=>!stopping && !idleExiting && [null,'ADMIN_PAUSED'].includes(admissionBlock()) &&
+        !projects.busy()&&idleCandidate(store.inspect(),rpc.status(),performance.now()-lastClient,interval);
+      if(!eligible())return;
       try{
@@ -227,7 +221,4 @@ export function openDevelopment(role){
         // One JS turn closes admission after the last asynchronous check.
-        const view=idleView();
-        if(!view)return;
+        if(!eligible())return;
         if(projects.pendingSession())finishOff(state);
-        // Takeover invalidates the previous observation even when there is no session to retire.
-        else if(view.node.power==='UNKNOWN')recordOff(state);
         idleExiting=true;
diff --git a/linux/image/Controller/src/dev-service.mjs.in b/linux/image/Controller/src/dev-service.mjs.in
--- a/linux/image/Controller/src/dev-service.mjs.in
+++ b/linux/image/Controller/src/dev-service.mjs.in
@@ -186,3 +186,3 @@ export function openDevelopment(role){
   },500).unref();
-  function recordOff(state){
+  function finishOff(state){
     need(state==='OFF'&&!projects.busy(),'SESSION_BUSY','EVIDENCE');
@@ -190,5 +190,2 @@ export function openDevelopment(role){
     store.observeLinux({power:'OFF',agentHealth:'UNKNOWN',offline:true,capacity:true,exclusive:true});
-  }
-  function finishOff(state){
-    recordOff(state);
     audit({event:'SESSION_OFF',...projects.endSession(state)});
@@ -203,8 +200,5 @@ export function openDevelopment(role){
     if(!guestBoot){
-      const idleView=()=>{
-        if(stopping||idleExiting||![null,'ADMIN_PAUSED'].includes(admissionBlock())||projects.busy())return null;
-        const view=store.inspect();
-        return idleCandidate(view,rpc.status(),performance.now()-lastClient,interval)?view:null;
-      };
-      if(!idleView())return;
+      const eligible=()=>!stopping && !idleExiting && [null,'ADMIN_PAUSED'].includes(admissionBlock()) &&
+        !projects.busy()&&idleCandidate(store.inspect(),rpc.status(),performance.now()-lastClient,interval);
+      if(!eligible())return;
       try{
@@ -213,7 +207,4 @@ export function openDevelopment(role){
         // One JS turn closes admission after the last asynchronous check.
-        const view=idleView();
-        if(!view)return;
+        if(!eligible())return;
         if(projects.pendingSession())finishOff(state);
-        // Takeover invalidates the previous observation even when there is no session to retire.
-        else if(view.node.power==='UNKNOWN')recordOff(state);
         idleExiting=true;
```
