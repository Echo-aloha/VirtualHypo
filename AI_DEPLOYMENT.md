# AI-assisted deployment

**V3.0.4 public source maintenance release.** See [owner controls](owner/README.md) and the [scoped site results](docs/maintenance/V304-SUMMARY.md). See the [maintenance summary](docs/maintenance/DEP-01-SUMMARY.md). AI-Assisted Deployment requires an operator-provided [environment](PREREQUISITES.md) and a local agent such as Codex. On a blank host, limit the assessment to phases 1–2. Independent first-site trust enrollment is planned for V3.1.0. This version has no fully verified procedure to establish it. Stop when [required evidence](docs/GAPS.md) is missing. Never invent history, bypass checks or weaken controls.

| Phase | Agent action | Required evidence to advance |
| --- | --- | --- |
| 1. Inventory | Confirm target, read [prerequisites](PREREQUISITES.md), check supported VM versions, CPU, memory and free storage. Identify existing assets without opening private data. | Redacted inventory, operator-selected empty lab, no collision or pending work. |
| 2. Verify source | Verify distribution checksums against a separately authenticated release. Inspect manifest, locks, role tools and registry hashes. Use the read-only assembly check below in an approved offline build lab. | Three valid role registries, independent tool pins, complete dependency inventory and written gap assessment. |
| 3. Bind | Prepare a private per-file plan under [binding rules](docs/BINDINGS.md). | A separately approved installation policy, reviewed literal values and expected output hashes, including every historical dependency of a selected tool. |
| 4. Build | Follow [build inputs](DEPENDENCIES.md) and stage [Windows](windows/README.md), [Linux](linux/README.md) and [Client](client/README.md) separately. | Logs, compiler provenance, exact input/output hashes and independently checked inventories. |
| 5. Enroll | Obtain operator consent for each privileged change set. Apply only a separately reviewed target-specific plan following [trust initialization](docs/TRUST.md). | Closed state, authenticated identities, protected roots, unchanged unrelated resources and independently verified recovery plan. |
| 6. Qualify | Use [acceptance](docs/ACCEPTANCE.md), one platform at a time. | Positive and negative receipts, delivered artifacts and verified cleanup. Record all failures and unresolved states. |
| 7. Operate | Use least-privilege CLI/MCP only within the approved scope. | Retain a private change inventory and use [recovery and retirement](docs/RECOVERY.md) when necessary. |

## Choose the scenario

Use the [scenario table](assembly/README.md). Select first-build for a blank site, maintenance-build for a verified existing installation and replay for historical inspection. Verify the full source first. Use the selected independent profile only in a fresh private staging root. The initial input check does not render a domain. Follow [Linux commissioning](docs/LINUX_FIRST_BOOT.md) or [Windows commissioning](docs/WINDOWS_FIRST_BOOT.md) and the [channel inventory](docs/WINDOWS_MEDIA.md). The [seed writer](docs/SEED_MEDIA.md) is available. Its execution requires an approved isolated build host.

## Read-only source check

In a disposable offline copy, enter each role directory. First verify the Python interpreter, assembler file and root manifest from independent approved inputs. Use the matching component registrySHA256 only after that authentication. The following PowerShell example assumes the operator has provided the expected value in the process environment.

```powershell
if ($env:VH_EXPECTED_REGISTRY -notmatch '^[0-9A-Fa-f]{64}$') { throw 'Missing approved registry digest' }
python -I -B tools/assemble.py $env:VH_EXPECTED_REGISTRY
if ($LASTEXITCODE) { throw 'Source verification failed' }
python -I -B tools/test_assembly.py
if ($LASTEXITCODE) { throw 'Assembly fixtures failed' }
```

The first command checks source templates without approving deployment. The tests use temporary synthetic data. Keep registry output count, tool identity and exit codes. Static verification cannot establish ownership of a configured VM.

## Copyable agent prompt

```text
Help me assess VirtualHypo 3.0.4 for an isolated private lab. Read AGENTS.md, VERSION_MANIFEST.json, PREREQUISITES.md, AI_DEPLOYMENT.md and docs/GAPS.md. Select first-build, maintenance-build or replay, explain the choice and begin with an offline, read-only inventory. Report the target, the evidence for each requirement and any conflicts without exposing paths, keys or identity values. Verify the approved source checksums and inspect both dedicated controller routes. Distinguish the base source, selected image and historical procedures. Do not use other installations or unapproved networks. Stop before privileged or state-changing operations, identify the exact resources, rollback limits and required approval. Do not invent prior-domain records, identities, trust anchors, permits or expected hashes. For V3.0.4, stop at the documented missing bootstrap inputs. If an independently reviewed successor closes those gaps, request explicit permission before each change set, keep admission closed through verification and follow the acceptance and recovery checklists. Return a redacted evidence table with PASS, FAIL, BLOCKED or NOT RUN. Never publish anything.
```

```text
请评估 VirtualHypo 3.0.4 在独立实验环境的部署条件。先读 AGENTS.md、版本清单、基础环境、AI 部署指南和 docs/GAPS.md。先按 assembly/README.md 判断属于首次构建、维护构建还是历史复原。空白站点不可套用旧域退役流程。仅做离线只读盘点，逐项列出证据、冲突和缺失输入。核对独立批准的摘要及两条专属控制链，区分开发源、实际选件和历史维护步骤。不得接触现役实例、泄露身份、访问未经批准的网络、猜测信任值或补造旧域记录。V3.0.4 在首次初始化缺口处停止。后续经审查的版本若已解决缺口，任何高权限或状态变更前仍须说明对象、影响、验证和回退边界并获明确授权。保持准入关闭，逐项完成验收。返回脱敏的通过、失败、阻断、未运行清单，不得发布。
```
