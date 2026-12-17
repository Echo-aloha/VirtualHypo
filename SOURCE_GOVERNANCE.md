# Development, releases and runtime safety

The V3.0.1 source release begins with an independently audited public snapshot. No private history or deployment manifest belongs here. VERSION and VERSION_MANIFEST.json describe the source. Release records must identify the exact approved tree and distribution hash. The owner has approved Apache-2.0 for project-owned materials. A public tag or upload requires separate approval of the exact release scope.

Work in focused fix, feature, experiment or release branches. Preserve role boundaries and offline controls. Require source, tests, rendering rules, reproducible inputs, sanitized evidence and a rollback assessment for changes. Report negative outcomes and missing proof. Retire superseded versions by documentation without moving a published tag. Use a patch release for compatible fixes, a minor version for compatible additions and a major version for incompatible changes.

Review all paths, rendered and unrendered data, dependency locks, notices, generated archives and Git metadata before release. Do not commit actual trust inputs, incident records, credentials, databases, OS images, local paths or build products. Keep evidence independently protected and refer to it by operator-controlled records outside the distribution.

## Development and maintenance policy

1. Runtime controls constrain untrusted programs, AI tasks, unauthorized access and dangerous actions. Authorized developers may edit code, verifiers, security mechanisms and maintenance programs in an isolated branch. Historical hashes and file lists describe that release.
2. Work within the approved scope needs no per-file permission. Assemble, build and validate one candidate. The owner authorizes the target, complete change set, acceptance plan and recovery limits together before deployment. Development access confers no right to change live state, bypass controls or fabricate evidence.
3. Verify the old installation as it stands. Establish the successor through its final build, trusted inventory and owner approval. Preserve isolation, identities, resources, delivery, cleanup and trusted recovery. Correct a broken verifier at its source instead of accumulating compatibility layers.
4. Justify each new tool, lock, state machine or runtime check with a concrete threat, a gap in existing protection, cost and a way to test it. Reuse existing controls. Verify the complete tree at install and cutover. A local fix alone does not justify stronger policy or full scans on every launch.
5. Identify the issue → edit isolated source → build one complete candidate → validate → obtain owner approval → drain work → temporarily isolate all affected entry points → update safely → verify → restore service. Prefer existing OS controls and protected directories. An interrupted update must remain unavailable across process exit and reboot. Preserve originals and recover through an authorized procedure.
6. Maintenance must be independent of the software being serviced. The same harness can continue after disconnecting VH MCP, restarting if needed and confirming that processes have exited and local maintenance authority is available. Avoid unnecessary CLI installations, application switches and repeated manual steps.
7. Match tests to actual impact and security goals. Reuse relevant evidence with matching inputs. Models cannot replace required live checks. Record failures, environment limits, untested cases and inapplicable cases separately. Environment limits alone do not prove defects. Inapplicable checks do not block release.
8. Track unrelated findings in the [backlog](docs/maintenance/BACKLOG.md). A focused change does not trigger a full architecture review by default. Resolve all necessary in-scope changes independently and submit one complete result.

## V3.0.7 优先规则· VirtualHypo 自身维护

以开发、构建、调试、修复、维护、升级或验证 VH 自身为目的时，禁止向 VH-Linux 或 VH-Windows 提交业务任务。本条例外优先于普通项目默认规则。使用独立宿主工作树、私有临时目录、本机已审查工具、合成数据及独立模块副本，或独立于现役 VH 的环境。条件不足就报告，不回退到现役 VH。不得在现役 Guest、运行盘或业务入口做故障注入、边界测试或复杂回归，不改防护以通过测试。恢复、部署及生命周期操作从独立宿主维护环境发起，遵守所有者授权。仅在修复完成、离线验证通过并取得明确实机验收授权后，才可经正式 VH 入口提交最小、低风险的正常业务验收任务，不夹带修复程序或测试夹具。

VH 自身故障（含 BLOCKED）直接由独立宿主离线修复，不以 VH 业务、Guest、自动恢复、正常启动或退役为前提。验证通过且获授权后，隔离入口、确认停用、备份程序配置/ACL/登记，由宿主管理员直接替换获准文件，同步清单和可信登记并回读核验。程序安装、事故数据交接和实机验收分开处理。保全数据库、账本、运行盘及历史证据，不伪造裁决或绕过校验。仅确有需要且获授权时使用限定特权机制，验收通过后才恢复使用。

普通业务仍遵守个人隔离规则及专属路由。只读维护不得唤醒节点。

普通项目在隔离环境或权限不可用时报告限制，不得自行回退宿主。前一任务完成清场和交付后可直接提交下一平台，业务严格串行。
