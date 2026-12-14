# Client Perf1

The independent client image selects 31 files. Use the role-local package lock, approved Node and offline dependency tree. Preserve the selected transport, service, task store and node entry variants. The historical [incremental builder](maintenance/build.ps1.in) requires a previous package. Use the [first-build profile](../assembly/README.md) to stage the image without an old ZIP. A complete build still requires approved target-specific binding and an enrolled service.

For an already enrolled installation, configure two explicit local process profiles with absolute approved paths. Do not use a shell command assembled from job text.

| Route | Configuration |
| --- | --- |
| Linux | Invoke the approved Client Node executable with the installed Client mcp.mjs or cli.mjs. Set VH3_SCOPE to linux-dev only for that child. |
| Windows | Invoke approved PowerShell 7 with -NoLogo -NoProfile -NonInteractive -File followed by the installed Windows Harness path and -Mode MCP or -Mode CLI. The Harness selects the Windows client and credential scope. |

Use only role-matched modules. The Linux client image does not supply Windows readiness logic. Do not set test transport, inject raw tokens, share a bridge or copy credentials into configuration. Verify node identity after explicit clearance for a potential wake. See [acceptance](../docs/ACCEPTANCE.md).
