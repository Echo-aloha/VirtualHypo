# Binding contract

The source of truth for a slot is the tuple of role, logical path and complete token in that role's bindings.json. Its line is a navigation aid. Numbering is local to each file and may be discontinuous. Resolve roles independently. The path in source.json describes the output. The stored path carries the actual bytes and may end in .in.

| Categories | Value source and check |
| --- | --- |
| HOST_ROOT, PROGRAM_ROOT, SYSTEM_ROOT, PROFILE, LOCATION, WORKDIR, WORKTREE, ARCHIVE | Use the approved target layout and the applicable account's known folders. Resolve each ancestor on the target, reject links or redirection and verify ownership, ACLs, intended drive and canonical spelling. Archive means independently pinned input, never a live directory. |
| HOSTNAME, NAMESPACE, ADMIN_USER, SERVICE_ACCOUNT, SYSTEM_ACCOUNT | Read actual registered VM, service, machine, user or namespace values from the approved inventory. Cross-check target and principal mappings. Do not synthesize users from strings. |
| DRIVE, HOST_DRIVE, WORK_DRIVE, PARTITION | Match the bound disk, volume, partition and actual file identity. Host storage and the guest workspace are different domains. A letter check must agree with the corresponding volume lookup. Supply the literal fragment required at each occurrence, including a colon only when absent from the surrounding text and required. |
| GUID, SID, CAPABILITY | Read VM and disk identities from their providers and principals from the security authority. For the worker capability confirm the approved system capability class and vmWorkerProcess membership. Reconcile its SID across the ACL checks. Never substitute a generic principal. New identifiers are generated only by approved enrollment code. |
| HEX | Determine algorithm, byte range, representation, casing and authority from the exact consuming expression. This includes published media digests, build outputs, pins, IDs and approval references. An independently authenticated expectation must predate acceptance. |
| PERIOD, EXPIRY, TIME, TRACE, HISTORY, HISTORIC | Require a genuine signed or otherwise authenticated predecessor record and review the expected format and units. Some mark filenames, prior transactions or test sources. No default epoch, current-time substitute or fake history. |
| AUTHORIZATION | An explicit JSON boolean from the authorized decision for this exact deployment, bound to the approved manifest and issuer evidence. No default. The release template is intentionally incomplete JSON until authorized. Do not invent a decision. |
| LEGACY_TOOL | A legacy clone prerequisite. Verify its approved root and both readiness and environment checks. Without that independent material the legacy procedure is unavailable. |

## Rendering and independent checks

1. Audit each occurrence against its language and context. Values are UTF-8 literal fragments with correct quoting for the consuming language, never shell commands. A value must be nonempty, at most 1024 characters, without NUL, line endings or nested tokens. Review independently for injection. The assembler checks bytes and structure only.
2. Use a private JSON plan with exactly `role`, `source` and `outputs`. Copy role and source from the exact approved scenario registry. Index outputs by **every** logical path. Each row contains `values` mapping complete tokens to reviewed fragments and `sha256` for the independently approved rendered file. Use an empty object for a file without slots. Never embed a secret. Keep plan, approval hash and proof outside the repository.
3. In a protected, private offline build lab with no concurrent writers, verify the plan hash separately. Use the unchanged assembler from that role. Both input and new output directory must be absolute, outside the role tree and free of links. Supply only the independently approved arguments shown below.

```text
python -I -B tools/assemble.py REGISTRY_SHA256 --approval ABSOLUTE_PLAN --approval-sha256 PLAN_SHA256 --output NEW_PRIVATE_DIRECTORY
```

4. Reject duplicate paths, unexpected names, links, reparse points, extra files, unresolved fields, digest drift and conflicting host or guest mappings. Re-read all output bytes independently. Quarantine partial output. A successful render never creates a trusted installation.

**Exact coverage.** The assembler requires every entry of the authenticated [scenario registry](../assembly/README.md). The original registry remains the full source and replay contract. Build profiles omit unrelated maintenance and tests. Never trim a registry or invent an unresolved value. The Linux runtime still requires independent ledger evidence.
